/* DeckRec Pro — Asynchronous PipeWire/PulseAudio monitor + optional mic capture thread. */
#define _GNU_SOURCE
#include "deckrec.h"

#include <libavutil/channel_layout.h>
#include <libavutil/frame.h>
#include <libavutil/opt.h>
#include <math.h>
#include <pulse/pulseaudio.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#define AUDIO_SAMPLE_RATE 48000
#define AUDIO_CHANNELS 2
#define RING_CAP_FRAMES (AUDIO_SAMPLE_RATE * 2) /* 2s ring buffer */

typedef struct {
    float buf[RING_CAP_FRAMES * AUDIO_CHANNELS];
    size_t rpos;
    size_t wpos;
    size_t count;
    bool muted;
    pthread_mutex_t mu;
} FloatRing;

static void ring_init(FloatRing *r) {
    memset(r->buf, 0, sizeof(r->buf));
    r->rpos = r->wpos = r->count = 0;
    r->muted = false;
    pthread_mutex_init(&r->mu, NULL);
}

static void ring_destroy(FloatRing *r) {
    pthread_mutex_destroy(&r->mu);
}

static void ring_push(FloatRing *r, const float *samples, size_t frames) {
    pthread_mutex_lock(&r->mu);
    if (r->muted) { pthread_mutex_unlock(&r->mu); return; }
    for (size_t i = 0; i < frames; i++) {
        if (r->count == RING_CAP_FRAMES) {
            r->rpos = (r->rpos + 1) % RING_CAP_FRAMES;
            r->count--;
        }
        size_t idx = r->wpos * AUDIO_CHANNELS;
        r->buf[idx + 0] = samples[i * 2 + 0];
        r->buf[idx + 1] = samples[i * 2 + 1];
        r->wpos = (r->wpos + 1) % RING_CAP_FRAMES;
        r->count++;
    }
    pthread_mutex_unlock(&r->mu);
}

static size_t ring_pop(FloatRing *r, float *dst, size_t frames) {
    pthread_mutex_lock(&r->mu);
    size_t n = (frames < r->count) ? frames : r->count;
    for (size_t i = 0; i < n; i++) {
        size_t idx = r->rpos * AUDIO_CHANNELS;
        dst[i * 2 + 0] = r->buf[idx + 0];
        dst[i * 2 + 1] = r->buf[idx + 1];
        r->rpos = (r->rpos + 1) % RING_CAP_FRAMES;
    }
    r->count -= n;
    pthread_mutex_unlock(&r->mu);
    return n;
}

typedef struct {
    pa_stream *stream;
    FloatRing *ring;
} StreamBind;

struct AudioCapture {
    MuxSink *mux_sink;
    AVCodecContext *enc_ctx;
    AVCodecContext *mic_enc_ctx;
    int64_t start_mono_ns;
    int capture_system;
    int capture_mic;
    float mic_gain;
    int separate_audio_tracks;
    int selftest_tone;

    volatile int stop_flag;
    pthread_t enc_thread;
    bool threads_started;

    pa_threaded_mainloop *ml;
    pa_context *ctx;
    StreamBind sys_bind;
    StreamBind mic_bind;
};

static void stream_read_cb(pa_stream *s, size_t nbytes, void *userdata) {
    (void)nbytes;
    StreamBind *bind = (StreamBind *)userdata;
    const void *data = NULL;
    size_t bytes = 0;
    while (pa_stream_readable_size(s) > 0) {
        if (pa_stream_peek(s, &data, &bytes) < 0) break;
        if (bytes == 0) break;
        if (data && bind && bind->ring) {
            size_t frames = bytes / (sizeof(float) * AUDIO_CHANNELS);
            if (frames > 0) ring_push(bind->ring, (const float *)data, frames);
        }
        pa_stream_drop(s);
    }
}

static pa_stream *open_rec_stream(pa_context *ctx, const char *name, const char *dev, StreamBind *bind) {
    pa_sample_spec ss = {
        .format = PA_SAMPLE_FLOAT32LE,
        .rate = AUDIO_SAMPLE_RATE,
        .channels = AUDIO_CHANNELS,
    };
    pa_buffer_attr attr;
    memset(&attr, 0, sizeof(attr));
    attr.maxlength = (uint32_t)-1;
    attr.fragsize = (uint32_t)(AUDIO_SAMPLE_RATE / 50 * sizeof(float) * AUDIO_CHANNELS); /* 20ms */

    pa_stream *s = pa_stream_new(ctx, name, &ss, NULL);
    if (!s) return NULL;
    bind->stream = s;
    pa_stream_set_read_callback(s, stream_read_cb, bind);
    if (pa_stream_connect_record(s, dev, &attr, PA_STREAM_ADJUST_LATENCY) < 0) {
        pa_stream_unref(s);
        bind->stream = NULL;
        return NULL;
    }
    return s;
}

static void ctx_state_cb(pa_context *c, void *userdata) {
    AudioCapture *ac = (AudioCapture *)userdata;
    pa_context_state_t st = pa_context_get_state(c);
    if (st == PA_CONTEXT_READY) {
        if (ac->capture_system && !ac->sys_bind.stream) {
            open_rec_stream(c, "DeckRec System Audio", "@DEFAULT_MONITOR@", &ac->sys_bind);
        }
        if (ac->capture_mic && !ac->mic_bind.stream) {
            open_rec_stream(c, "DeckRec Microphone", "@DEFAULT_SOURCE@", &ac->mic_bind);
        }
    }
    pa_threaded_mainloop_signal(ac->ml, 0);
}

static void init_pulse(AudioCapture *ac) {
    if (!ac->capture_system && !ac->capture_mic) return;
    ac->ml = pa_threaded_mainloop_new();
    if (!ac->ml) return;
    ac->ctx = pa_context_new(pa_threaded_mainloop_get_api(ac->ml), "DeckRecPro");
    if (!ac->ctx) return;

    pa_context_set_state_callback(ac->ctx, ctx_state_cb, ac);
    if (pa_context_connect(ac->ctx, NULL, PA_CONTEXT_NOFAIL, NULL) < 0) {
        fprintf(stderr, "[audio] pa_context_connect failed\n");
        return;
    }
    pa_threaded_mainloop_start(ac->ml);
}

static void fill_audio_frame(AVFrame *frame, const float *pcm, int frame_samples, enum AVSampleFormat fmt) {
    if (fmt == AV_SAMPLE_FMT_FLTP) {
        float *ch0 = (float *)frame->data[0];
        float *ch1 = (float *)frame->data[1];
        for (int i = 0; i < frame_samples; i++) {
            float l = pcm[i * 2 + 0];
            float r = pcm[i * 2 + 1];
            if (l > 1.0f) l = 1.0f;
            if (l < -1.0f) l = -1.0f;
            if (r > 1.0f) r = 1.0f;
            if (r < -1.0f) r = -1.0f;
            ch0[i] = l;
            ch1[i] = r;
        }
    } else if (fmt == AV_SAMPLE_FMT_S16) {
        int16_t *dst = (int16_t *)frame->data[0];
        for (int i = 0; i < frame_samples * AUDIO_CHANNELS; i++) {
            float v = pcm[i];
            if (v > 1.0f) v = 1.0f;
            if (v < -1.0f) v = -1.0f;
            dst[i] = (int16_t)(v * 32767.0f);
        }
    }
}

static int encode_and_write_audio_frame(MuxSink *sink, MuxTrackKind track,
                                        AVCodecContext *enc, AVFrame *frame, int64_t pts) {
    frame->pts = pts;
    int ret = avcodec_send_frame(enc, frame);
    if (ret < 0) return ret;
    AVPacket *pkt = av_packet_alloc();
    if (!pkt) return AVERROR(ENOMEM);
    while (ret >= 0) {
        ret = avcodec_receive_packet(enc, pkt);
        if (ret == AVERROR(EAGAIN) || ret == AVERROR_EOF) {
            ret = 0;
            break;
        }
        if (ret < 0) break;
        int wret = deckrec_mux_write_packet(sink, track, pkt, enc->time_base);
        av_packet_unref(pkt);
        if (wret < 0) {
            ret = wret;
            break;
        }
    }
    av_packet_free(&pkt);
    return ret;
}

static void flush_audio_encoder(MuxSink *sink, MuxTrackKind track, AVCodecContext *enc) {
    if (!enc) return;
    avcodec_send_frame(enc, NULL);
    AVPacket *pkt = av_packet_alloc();
    if (!pkt) return;
    while (avcodec_receive_packet(enc, pkt) == 0) {
        deckrec_mux_write_packet(sink, track, pkt, enc->time_base);
        av_packet_unref(pkt);
    }
    av_packet_free(&pkt);
}

static void *audio_enc_worker(void *arg) {
    AudioCapture *ac = (AudioCapture *)arg;
    const int frame_samples = ac->enc_ctx->frame_size > 0 ? ac->enc_ctx->frame_size : 1024;
    const bool dual_tracks = (ac->separate_audio_tracks != 0 && ac->mic_enc_ctx != NULL);
    float *sys_pcm = calloc((size_t)frame_samples * AUDIO_CHANNELS, sizeof(float));
    float *mic_pcm = calloc((size_t)frame_samples * AUDIO_CHANNELS, sizeof(float));
    AVFrame *frame = av_frame_alloc();
    AVFrame *mic_frame = dual_tracks ? av_frame_alloc() : NULL;
    if (!sys_pcm || !mic_pcm || !frame || (dual_tracks && !mic_frame)) goto done;

    frame->nb_samples = frame_samples;
    frame->format = ac->enc_ctx->sample_fmt;
    av_channel_layout_copy(&frame->ch_layout, &ac->enc_ctx->ch_layout);
    frame->sample_rate = AUDIO_SAMPLE_RATE;
    if (av_frame_get_buffer(frame, 0) < 0) goto done;

    if (dual_tracks) {
        mic_frame->nb_samples = frame_samples;
        mic_frame->format = ac->mic_enc_ctx->sample_fmt;
        av_channel_layout_copy(&mic_frame->ch_layout, &ac->mic_enc_ctx->ch_layout);
        mic_frame->sample_rate = AUDIO_SAMPLE_RATE;
        if (av_frame_get_buffer(mic_frame, 0) < 0) goto done;
    }

    int64_t total_samples = 0;
    double tone_phase = 0.0;

    while (!ac->stop_flag) {
        int64_t target_samples =
            (int64_t)(((double)(deckrec_mono_ns() - (uint64_t)ac->start_mono_ns) / 1e9) * AUDIO_SAMPLE_RATE);
        if (total_samples + frame_samples > target_samples) {
            struct timespec ts = { .tv_sec = 0, .tv_nsec = 5000000 }; /* 5 ms */
            nanosleep(&ts, NULL);
            continue;
        }

        memset(sys_pcm, 0, (size_t)frame_samples * AUDIO_CHANNELS * sizeof(float));
        memset(mic_pcm, 0, (size_t)frame_samples * AUDIO_CHANNELS * sizeof(float));

        size_t got_sys = 0;
        if (ac->capture_system) {
            got_sys = ring_pop(ac->sys_bind.ring, sys_pcm, (size_t)frame_samples);
        }
        size_t got_mic = 0;
        if (ac->capture_mic) {
            got_mic = ring_pop(ac->mic_bind.ring, mic_pcm, (size_t)frame_samples);
        }

        if (ac->selftest_tone && got_sys == 0) {
            for (int i = 0; i < frame_samples; i++) {
                float s = 0.12f * sinf((float)tone_phase);
                tone_phase += 2.0 * M_PI * 440.0 / AUDIO_SAMPLE_RATE;
                if (tone_phase > 2.0 * M_PI) tone_phase -= 2.0 * M_PI;
                sys_pcm[i * 2 + 0] = s;
                sys_pcm[i * 2 + 1] = s;
            }
        }

        if (got_mic > 0) {
            for (int i = 0; i < frame_samples * AUDIO_CHANNELS; i++) {
                float g = mic_pcm[i] * ac->mic_gain;
                if (g > 1.0f) g = 1.0f;
                if (g < -1.0f) g = -1.0f;
                mic_pcm[i] = g;
            }
            if (!dual_tracks) {
                for (int i = 0; i < frame_samples * AUDIO_CHANNELS; i++) {
                    float mixed = sys_pcm[i] + mic_pcm[i];
                    if (mixed > 1.0f) mixed = 1.0f;
                    if (mixed < -1.0f) mixed = -1.0f;
                    sys_pcm[i] = mixed;
                }
            }
        }

        if (av_frame_make_writable(frame) < 0) break;
        fill_audio_frame(frame, sys_pcm, frame_samples, ac->enc_ctx->sample_fmt);
        encode_and_write_audio_frame(ac->mux_sink, MUX_TRACK_AUDIO, ac->enc_ctx, frame, total_samples);

        if (dual_tracks && mic_frame) {
            if (av_frame_make_writable(mic_frame) >= 0) {
                fill_audio_frame(mic_frame, mic_pcm, frame_samples, ac->mic_enc_ctx->sample_fmt);
                encode_and_write_audio_frame(ac->mux_sink, MUX_TRACK_MIC, ac->mic_enc_ctx, mic_frame, total_samples);
            }
        }

        total_samples += frame_samples;
    }

    flush_audio_encoder(ac->mux_sink, MUX_TRACK_AUDIO, ac->enc_ctx);
    if (dual_tracks) {
        flush_audio_encoder(ac->mux_sink, MUX_TRACK_MIC, ac->mic_enc_ctx);
    }

done:
    if (mic_frame) av_frame_free(&mic_frame);
    if (frame) av_frame_free(&frame);
    free(sys_pcm);
    free(mic_pcm);
    return NULL;
}

AudioCapture *audio_capture_start(MuxSink *mux_sink,
                                  AVCodecContext *audio_enc,
                                  AVCodecContext *mic_enc,
                                  int64_t start_mono_ns,
                                  int capture_system,
                                  int capture_mic,
                                  float mic_gain,
                                  int separate_audio_tracks,
                                  int selftest_tone) {
    AudioCapture *ac = calloc(1, sizeof(*ac));
    if (!ac) return NULL;
    ac->mux_sink = mux_sink;
    ac->enc_ctx = audio_enc;
    ac->mic_enc_ctx = mic_enc;
    ac->start_mono_ns = start_mono_ns;
    ac->capture_system = capture_system;
    ac->capture_mic = capture_mic;
    ac->mic_gain = (mic_gain < 0.1f) ? 0.1f : (mic_gain > 2.0f ? 2.0f : mic_gain);
    ac->separate_audio_tracks = separate_audio_tracks;
    ac->selftest_tone = selftest_tone;

    ac->sys_bind.ring = malloc(sizeof(FloatRing));
    ac->mic_bind.ring = malloc(sizeof(FloatRing));
    if (!ac->sys_bind.ring || !ac->mic_bind.ring) {
        free(ac->sys_bind.ring);
        free(ac->mic_bind.ring);
        free(ac);
        return NULL;
    }
    ring_init(ac->sys_bind.ring);
    ring_init(ac->mic_bind.ring);

    init_pulse(ac);
    if (pthread_create(&ac->enc_thread, NULL, audio_enc_worker, ac) != 0) {
        audio_capture_stop_and_flush(ac);
        return NULL;
    }
    ac->threads_started = true;
    return ac;
}

void audio_capture_mute(AudioCapture *ac, bool mute) {
    if (!ac) return;
    FloatRing *rings[] = { ac->sys_bind.ring, ac->mic_bind.ring };
    for (int i = 0; i < 2; ++i) {
        FloatRing *r = rings[i];
        pthread_mutex_lock(&r->mu);
        r->muted = mute;
        r->count = r->wpos = r->rpos = 0;
        pthread_mutex_unlock(&r->mu);
    }
}

void audio_capture_stop_and_flush(AudioCapture *ac) {
    if (!ac) return;
    ac->stop_flag = 1;
    if (ac->threads_started) {
        pthread_join(ac->enc_thread, NULL);
        ac->threads_started = false;
    }
    if (ac->ml) {
        pa_threaded_mainloop_stop(ac->ml);
        pa_threaded_mainloop_lock(ac->ml);
        if (ac->sys_bind.stream) {
            pa_stream_disconnect(ac->sys_bind.stream);
            pa_stream_unref(ac->sys_bind.stream);
        }
        if (ac->mic_bind.stream) {
            pa_stream_disconnect(ac->mic_bind.stream);
            pa_stream_unref(ac->mic_bind.stream);
        }
        if (ac->ctx) {
            pa_context_disconnect(ac->ctx);
            pa_context_unref(ac->ctx);
        }
        pa_threaded_mainloop_unlock(ac->ml);
        pa_threaded_mainloop_free(ac->ml);
    }
    if (ac->sys_bind.ring) {
        ring_destroy(ac->sys_bind.ring);
        free(ac->sys_bind.ring);
    }
    if (ac->mic_bind.ring) {
        ring_destroy(ac->mic_bind.ring);
        free(ac->mic_bind.ring);
    }
    free(ac);
}
