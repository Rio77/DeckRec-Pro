/* DeckRec Pro — Zero-copy DRM/KMS universal plane capture. */
#define _GNU_SOURCE
#include "deckrec.h"

#include <drm_fourcc.h>
#include <errno.h>
#include <stddef.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>
#include <xf86drm.h>
#include <xf86drmMode.h>

#ifndef DRM_RDWR
#define DRM_RDWR O_RDWR
#endif

/* Inspired by ngryPie/DeckRec-Pro. Cache descriptors only, never frame data. */
struct DrmCapture {
    int fd;
    char *node;
    drmModePlaneRes *resources;
    drmModePropertyRes *properties[128];
    uint32_t connector, crtc, edid_prop, crtc_prop, edid_id;
    drmModePropertyBlobRes *edid;
    uint64_t until;
    CapturedFrame mode;
};

static drmModePropertyRes *property(DrmCapture *cap, uint32_t id) {
    size_t n = sizeof(cap->properties) / sizeof(cap->properties[0]);
    size_t slot = id % n;
    drmModePropertyRes *pr = cap->properties[slot];
    if (pr && pr->prop_id == id) return pr;
    if (pr) drmModeFreeProperty(pr);
    return cap->properties[slot] = drmModeGetProperty(cap->fd, id);
}

const char *drm_capture_node(DrmCapture *cap) { return cap->node; }

static const char *connector_type_name(uint32_t ctype) {
    switch (ctype) {
    case 1: return "VGA";
    case 2: return "DVI-I";
    case 3: return "DVI-D";
    case 4: return "DVI-A";
    case 5: return "Composite";
    case 6: return "SVIDEO";
    case 7: return "LVDS";
    case 8: return "Component";
    case 9: return "9PinDIN";
    case 10: return "DP";
    case 11: return "HDMI-A";
    case 12: return "HDMI-B";
    case 13: return "TV";
    case 14: return "eDP";
    case 15: return "Virtual";
    case 16: return "DSI";
    case 17: return "DPI";
    case DRM_MODE_CONNECTOR_WRITEBACK: return "Writeback";
    case 19: return "SPI";
    case 20: return "USB";
    default: return "Display";
    }
}

static bool is_internal_connector(uint32_t ctype) {
    return ctype == 14 /* eDP */ || ctype == 7 /* LVDS */ ||
           ctype == 16 /* DSI */ || ctype == 17 /* DPI */;
}

static int count_active_planes_for_crtc(int fd, const drmModePlaneRes *pres, uint32_t crtc_id) {
    if (!pres || crtc_id == 0) return 0;
    int count = 0;
    for (uint32_t i = 0; i < pres->count_planes; i++) {
        drmModePlane *plane = drmModeGetPlane(fd, pres->planes[i]);
        if (!plane) continue;
        if (plane->crtc_id == crtc_id && plane->fb_id != 0) {
            count++;
        }
        drmModeFreePlane(plane);
    }
    return count;
}

static bool is_crtc_active(int fd, uint32_t crtc_id) {
    bool active = true;
    drmModeObjectProperties *props =
        drmModeObjectGetProperties(fd, crtc_id, DRM_MODE_OBJECT_CRTC);
    if (!props) return true;
    for (uint32_t i = 0; i < props->count_props; i++) {
        drmModePropertyRes *pr = drmModeGetProperty(fd, props->props[i]);
        if (!pr) continue;
        if (strcmp(pr->name, "ACTIVE") == 0) {
            active = (props->prop_values[i] != 0);
            drmModeFreeProperty(pr);
            break;
        }
        drmModeFreeProperty(pr);
    }
    drmModeFreeObjectProperties(props);
    return active;
}

static uint32_t resolve_connector_crtc_id(int fd, const drmModeConnector *conn) {
    uint32_t crtc_id = 0;
    if (conn->encoder_id != 0) {
        drmModeEncoder *enc = drmModeGetEncoder(fd, conn->encoder_id);
        if (enc) {
            crtc_id = enc->crtc_id;
            drmModeFreeEncoder(enc);
        }
    }
    if (crtc_id == 0) {
        for (int p = 0; p < conn->count_props; p++) {
            drmModePropertyRes *prop = drmModeGetProperty(fd, conn->props[p]);
            if (!prop) continue;
            if (strcmp(prop->name, "CRTC_ID") == 0 && conn->prop_values[p] != 0) {
                crtc_id = (uint32_t)conn->prop_values[p];
                drmModeFreeProperty(prop);
                break;
            }
            drmModeFreeProperty(prop);
        }
    }
    return crtc_id;
}

static int read_panel_orientation(int fd, const drmModeConnector *conn) {
    int orientation = 0;
    for (int p = 0; p < conn->count_props; p++) {
        drmModePropertyRes *prop = drmModeGetProperty(fd, conn->props[p]);
        if (!prop) continue;
        if (strcmp(prop->name, "panel orientation") == 0) {
            uint64_t val = conn->prop_values[p];
            bool matched_enum = false;
            if (prop->enums && prop->count_enums > 0) {
                for (int e = 0; e < prop->count_enums; e++) {
                    if (prop->enums[e].value == val) {
                        const char *ename = prop->enums[e].name;
                        if (strcmp(ename, "Normal") == 0) orientation = 0;
                        else if (strcmp(ename, "Upside Down") == 0) orientation = 1;
                        else if (strcmp(ename, "Left Side Up") == 0) orientation = 2;
                        else if (strcmp(ename, "Right Side Up") == 0) orientation = 3;
                        else orientation = 0; /* e.g. "Unknown" */
                        matched_enum = true;
                        break;
                    }
                }
            }
            if (!matched_enum) {
                orientation = (val <= 3) ? (int)val : 0;
            }
            drmModeFreeProperty(prop);
            break;
        }
        drmModeFreeProperty(prop);
    }
    return orientation;
}

static int find_active_crtc(int fd, uint32_t *out_crtc_id, uint32_t *out_w,
                            uint32_t *out_h, uint32_t *out_vrefresh,
                            int *out_orientation, char *out_name, size_t name_sz,
                            int *out_is_external, DrmCapture *session) {
    drmModeRes *res = drmModeGetResources(fd);
    if (!res) return -1;

    drmModePlaneRes *pres = drmModeGetPlaneResources(fd);

    uint32_t chosen_crtc = 0, connector = 0;
    uint32_t cw = 0, ch = 0, vref = 60;
    int orientation = 0;
    int is_ext = 0;
    char best_name[32] = "unknown";
    int best_score = -1;

    for (int i = 0; i < res->count_connectors; i++) {
        if (session && session->connector && session->connector != res->connectors[i]) continue;
        drmModeConnector *conn = drmModeGetConnectorCurrent(fd, res->connectors[i]);
        if (!conn) continue;
        if (conn->connector_type == DRM_MODE_CONNECTOR_WRITEBACK ||
            conn->connection != DRM_MODE_CONNECTED) {
            drmModeFreeConnector(conn);
            continue;
        }

        uint32_t crtc_id = resolve_connector_crtc_id(fd, conn);
        if (crtc_id != 0) {
            drmModeCrtc *crtc = drmModeGetCrtc(fd, crtc_id);
            if (crtc && crtc->mode_valid && crtc->width > 0 && crtc->height > 0 &&
                is_crtc_active(fd, crtc_id)) {
                int n_planes = count_active_planes_for_crtc(fd, pres, crtc_id);
                bool ext = !is_internal_connector(conn->connector_type);
                int score = (n_planes > 0 ? 100 : 0) + (ext ? 10 : 0);
                if (score > best_score) {
                    best_score = score;
                    chosen_crtc = crtc->crtc_id;
                    connector = conn->connector_id;
                    cw = crtc->width;
                    ch = crtc->height;
                    vref = crtc->mode.vrefresh ? crtc->mode.vrefresh : 60;
                    orientation = read_panel_orientation(fd, conn);
                    is_ext = ext ? 1 : 0;
                    snprintf(best_name, sizeof(best_name), "%s-%u",
                             connector_type_name(conn->connector_type),
                             conn->connector_type_id);
                }
            }
            if (crtc) drmModeFreeCrtc(crtc);
        }
        drmModeFreeConnector(conn);
    }

    if (pres) drmModeFreePlaneResources(pres);
    drmModeFreeResources(res);
    if (best_score < 100) return -1;
    if (session) {
        session->connector = connector;
        session->crtc = chosen_crtc;
    }

    *out_crtc_id = chosen_crtc;
    *out_w = cw;
    *out_h = ch;
    *out_vrefresh = vref;
    *out_orientation = orientation;
    if (out_is_external) *out_is_external = is_ext;
    if (out_name && name_sz > 0) {
        snprintf(out_name, name_sz, "%s", best_name);
    }
    return 0;
}

DrmCapture *drm_capture_open(void) {
    int chosen_fd = -1;
    char *node = NULL;
    drmDevicePtr devices[32];
    int n = drmGetDevices2(0, devices, 32);
    if (n < 0) return NULL;
    for (int idx = 0; idx < n; ++idx) {
        drmDevicePtr dev = devices[idx];
        int need = (1 << DRM_NODE_PRIMARY) | (1 << DRM_NODE_RENDER);
        if ((dev->available_nodes & need) != need) continue;
        int fd = open(dev->nodes[DRM_NODE_PRIMARY], O_RDWR | O_CLOEXEC | O_NOFOLLOW);
        if (fd < 0) continue;
        drmSetClientCap(fd, DRM_CLIENT_CAP_UNIVERSAL_PLANES, 1);
        drmSetClientCap(fd, DRM_CLIENT_CAP_ATOMIC, 1);
        uint32_t cid, w, h, vr;
        int ori, ext;
        if (find_active_crtc(fd, &cid, &w, &h, &vr, &ori, NULL, 0, &ext, NULL) ||
            (chosen_fd >= 0 && !ext)) {
            close(fd);
            continue;
        }
        char *candidate = drmGetRenderDeviceNameFromFd(fd);
        if (!candidate || strcmp(candidate, dev->nodes[DRM_NODE_RENDER])) {
            free(candidate);
            close(fd);
            continue;
        }
        if (chosen_fd >= 0) close(chosen_fd);
        free(node);
        chosen_fd = fd;
        node = candidate;
        if (ext) break;
    }
    drmFreeDevices(devices, n);
    if (chosen_fd < 0) return NULL;
    int final_fd = chosen_fd;
    DrmCapture *cap = calloc(1, sizeof(*cap));
    if (!cap) {
        free(node);
        close(final_fd);
        return NULL;
    }
    cap->node = node;
    cap->fd = final_fd;
    return cap;
}

void drm_capture_close(DrmCapture *cap) {
    if (!cap) return;
    if (cap->fd >= 0) close(cap->fd);
    free(cap->node);
    if (cap->resources) drmModeFreePlaneResources(cap->resources);
    if (cap->edid) drmModeFreePropertyBlob(cap->edid);
    for (size_t i = 0; i < sizeof(cap->properties)/sizeof(cap->properties[0]); ++i)
        if (cap->properties[i]) drmModeFreeProperty(cap->properties[i]);
    free(cap);
}

int drm_capture_probe(DrmCapture *cap, uint32_t *out_crtc_w, uint32_t *out_crtc_h,
                      uint32_t *out_vrefresh, int *out_orientation,
                      char *out_name, size_t name_sz, int *out_is_external) {
    if (!cap) return -1;
    uint32_t crtc_id = 0;
    return find_active_crtc(cap->fd, &crtc_id, out_crtc_w, out_crtc_h,
                            out_vrefresh, out_orientation, out_name, name_sz,
                            out_is_external, cap);
}

static void close_gem_handle(int fd, uint32_t handle) {
    if (handle == 0) return;
    struct drm_gem_close gc;
    memset(&gc, 0, sizeof(gc));
    gc.handle = handle;
    drmIoctl(fd, DRM_IOCTL_GEM_CLOSE, &gc);
}

static int cmp_planes_zpos(const void *a, const void *b) {
    const CapturedPlane *pa = (const CapturedPlane *)a;
    const CapturedPlane *pb = (const CapturedPlane *)b;
    if (pa->zpos != pb->zpos) return pa->zpos < pb->zpos ? -1 : 1;
    return (pa->plane_id > pb->plane_id) - (pa->plane_id < pb->plane_id);
}

/* A CRTC may be reused for another output. Recheck the original binding
 * after acquiring buffers, including the EDID blob on external displays. */
static bool same_monitor(const drmModePropertyBlobRes *original,
                         const drmModePropertyBlobRes *current) {
    return current && current->length >= 128 && current->data &&
        (!original || (original->length == current->length &&
         !memcmp(original->data, current->data, current->length)));
}

static bool bound_output(DrmCapture *cap) {
    drmModeObjectProperties *p = drmModeObjectGetProperties(cap->fd, cap->connector,
                                                          DRM_MODE_OBJECT_CONNECTOR);
    if (!p) return false;
    uint32_t crtc = 0, id = 0;
    for (uint32_t i = 0; i < p->count_props; ++i) {
        uint32_t key = p->props[i];
        if (!cap->crtc_prop || !cap->edid_prop) {
            drmModePropertyRes *pr = property(cap, key);
            if (!pr) continue;
            if (!strcmp(pr->name, "CRTC_ID")) cap->crtc_prop = key;
            if (!strcmp(pr->name, "EDID")) cap->edid_prop = key;
        }
        if (key == cap->crtc_prop) crtc = p->prop_values[i];
        if (key == cap->edid_prop) id = p->prop_values[i];
    }
    drmModeFreeObjectProperties(p);
    if (!crtc || crtc != cap->crtc) return false;
    if (!id) return !cap->mode.is_external && !cap->edid;
    if (cap->edid_id == id) return true;
    drmModePropertyBlobRes *blob = drmModeGetPropertyBlob(cap->fd, id);
    if (!blob) return false;
    bool ok = same_monitor(cap->edid, blob);
    if (ok) {
        if (cap->edid) drmModeFreePropertyBlob(cap->edid);
        cap->edid = blob;
        cap->edid_id = id;
    } else drmModeFreePropertyBlob(blob);
    return ok;
}

int drm_capture_grab(DrmCapture *cap, int include_overlays, int include_cursor,
                     CapturedFrame *out_frame) {
    memset(out_frame, 0, sizeof(*out_frame));
    if (!cap) return -1;

    uint64_t now = deckrec_mono_ns();
    CapturedFrame *m = &cap->mode;
    if (now >= cap->until || !cap->resources) {
        if (drm_capture_probe(cap, &m->crtc_w, &m->crtc_h, &m->vrefresh,
                              &m->panel_orientation, m->display_name,
                              sizeof(m->display_name), &m->is_external)) return -1;
        drmModePlaneRes *fresh = drmModeGetPlaneResources(cap->fd);
        if (!fresh) return -1;
        if (cap->resources) drmModeFreePlaneResources(cap->resources);
        cap->resources = fresh;
        cap->until = now + 250000000ULL;
    }
    memcpy(out_frame, m, offsetof(CapturedFrame, num_planes));
    drmModePlaneRes *pres = cap->resources;
    uint32_t crtc_id = cap->crtc;
    bool missing_base = false;
    for (uint32_t i = 0; i < pres->count_planes && out_frame->num_planes < DECKREC_MAX_PLANES; i++) {
        drmModePlane *plane = drmModeGetPlane(cap->fd, pres->planes[i]);
        if (!plane) {
            cap->until = 0;
            continue;
        }
        if (plane->crtc_id != crtc_id || plane->fb_id == 0) {
            drmModeFreePlane(plane);
            continue;
        }

        int ptype = 1;
        uint64_t zpos = 0;
        bool has_zpos = false, coverage = false, ignore_alpha = false, unknown = false;
        uint16_t alpha = UINT16_MAX;
        uint64_t plane_rot = DRM_MODE_ROTATE_0;
        int64_t crtc_x = 0, crtc_y = 0;
        uint64_t crtc_w = out_frame->crtc_w, crtc_h = out_frame->crtc_h;
        uint64_t src_x = 0, src_y = 0, src_w = 0, src_h = 0;

        drmModeObjectProperties *props =
            drmModeObjectGetProperties(cap->fd, plane->plane_id, DRM_MODE_OBJECT_PLANE);
        if (!props) {
            drmModeFreePlane(plane);
            missing_base = true;
            continue;
        }
        if (props) {
            for (uint32_t j = 0; j < props->count_props; j++) {
                drmModePropertyRes *pr = property(cap, props->props[j]);
                if (!pr) continue;
                uint64_t val = props->prop_values[j];
                if (strcmp(pr->name, "type") == 0) ptype = (int)val;
                else if (strcmp(pr->name, "zpos") == 0) { zpos = val; has_zpos = true; }
                else if (!strcmp(pr->name, "alpha")) alpha = (uint16_t)val;
                else if (!strcmp(pr->name, "pixel blend mode")) {
                    unknown = true;
                    for (int k = 0; k < pr->count_enums; ++k) {
                        if (pr->enums[k].value != val) continue;
                        const char *mode = pr->enums[k].name;
                        coverage = !strcmp(mode, "Coverage");
                        ignore_alpha = !strcmp(mode, "None");
                        unknown = !coverage && !ignore_alpha && strcmp(mode, "Pre-multiplied");
                        break;
                    }
                }
                else if (strcmp(pr->name, "rotation") == 0) plane_rot = val;
                else if (strcmp(pr->name, "CRTC_X") == 0) crtc_x = (int64_t)(int32_t)val;
                else if (strcmp(pr->name, "CRTC_Y") == 0) crtc_y = (int64_t)(int32_t)val;
                else if (strcmp(pr->name, "CRTC_W") == 0) crtc_w = val;
                else if (strcmp(pr->name, "CRTC_H") == 0) crtc_h = val;
                else if (strcmp(pr->name, "SRC_X") == 0) src_x = val;
                else if (strcmp(pr->name, "SRC_Y") == 0) src_y = val;
                else if (strcmp(pr->name, "SRC_W") == 0) src_w = val;
                else if (strcmp(pr->name, "SRC_H") == 0) src_h = val;
            }
            drmModeFreeObjectProperties(props);
        }

        if ((plane_rot & DRM_MODE_ROTATE_MASK) == 0) {
            plane_rot |= DRM_MODE_ROTATE_0;
        }

        if (!alpha || (ptype == 0 && !include_overlays) || (ptype == 2 && !include_cursor) ||
            crtc_w == 0 || crtc_h == 0) {
            drmModeFreePlane(plane);
            continue;
        }

        drmModeFB2 *fb2 = drmModeGetFB2(cap->fd, plane->fb_id);
        if (!fb2) {
            if (ptype == 1) missing_base = true;
            drmModeFreePlane(plane);
            continue;
        }

        CapturedPlane cp;
        memset(&cp, 0, sizeof(cp));
        for (int k = 0; k < DECKREC_MAX_DMABUF_PLANES; k++) cp.fds[k] = -1;
        cp.fourcc = fb2->pixel_format;
        cp.fb_w = fb2->width;
        cp.fb_h = fb2->height;
        cp.zpos = zpos;
        cp.has_zpos = has_zpos;
        cp.plane_id = plane->plane_id;
        cp.alpha = alpha;
        cp.coverage = coverage;
        cp.unknown_blend = unknown;
        cp.plane_rotation = plane_rot;
        cp.plane_type = ptype;
        cp.ignore_pixel_alpha = ignore_alpha;
        switch (cp.fourcc) {
        case DRM_FORMAT_XRGB8888: case DRM_FORMAT_XBGR8888:
        case DRM_FORMAT_XRGB2101010: case DRM_FORMAT_XBGR2101010:
        case DRM_FORMAT_RGB565: case DRM_FORMAT_NV12:
            cp.ignore_pixel_alpha = true;
            break;
        case DRM_FORMAT_ARGB8888: case DRM_FORMAT_ABGR8888:
        case DRM_FORMAT_ARGB2101010: case DRM_FORMAT_ABGR2101010:
            break;
        default:
            /* EGL provides alpha=1 for imported formats without an alpha channel. */
            break;
        }

        if (fb2->width > 0 && fb2->height > 0) {
            float sx = (float)(src_x >> 16);
            float sy = (float)(src_y >> 16);
            float sw = (src_w > 0) ? (float)(src_w >> 16) : (float)fb2->width;
            float sh = (src_h > 0) ? (float)(src_h >> 16) : (float)fb2->height;
            cp.src_x = sx / (float)fb2->width;
            cp.src_y = sy / (float)fb2->height;
            cp.src_w = sw / (float)fb2->width;
            cp.src_h = sh / (float)fb2->height;
        }
        cp.crtc_x = (float)crtc_x / (float)out_frame->crtc_w;
        cp.crtc_y = (float)crtc_y / (float)out_frame->crtc_h;
        cp.crtc_w = (float)crtc_w / (float)out_frame->crtc_w;
        cp.crtc_h = (float)crtc_h / (float)out_frame->crtc_h;

        bool export_ok = true;
        int n_unique = 0;
        uint32_t unique_handles[DECKREC_MAX_DMABUF_PLANES] = {0};
        /* GETFB2 returns a fresh handle per object. Close each once even on
         * partial export failure. The frame owns its exported fds directly. */
        for (int k = 0; k < DECKREC_MAX_DMABUF_PLANES; ++k) {
            uint32_t h = fb2->handles[k];
            if (!h) continue;
            int first = 0;
            while (first < k && fb2->handles[first] != h) ++first;
            if (first == k) unique_handles[n_unique++] = h;
            if (!export_ok) continue;
            if (first != k) cp.fds[k] = fcntl(cp.fds[first], F_DUPFD_CLOEXEC, 0);
            else if (drmPrimeHandleToFD(cap->fd, h, DRM_CLOEXEC, &cp.fds[k]) != 0)
                cp.fds[k] = -1;
            if (cp.fds[k] < 0) { export_ok = false; continue; }
            cp.num_planes = k + 1;
            cp.offsets[k] = fb2->offsets[k];
            cp.pitches[k] = fb2->pitches[k];
            cp.modifiers[k] = fb2->modifier;
        }
        for (int u = 0; u < n_unique; ++u) close_gem_handle(cap->fd, unique_handles[u]);
        if (ptype == 1 && (!export_ok || !cp.num_planes)) missing_base = true;
        drmModeFreeFB2(fb2);
        drmModeFreePlane(plane);

        if (export_ok && cp.num_planes > 0) {
            out_frame->planes[out_frame->num_planes++] = cp;
        } else {
            for (int k = 0; k < DECKREC_MAX_DMABUF_PLANES; k++) {
                if (cp.fds[k] >= 0) close(cp.fds[k]);
            }
        }
    }

    if (!out_frame->num_planes || missing_base || !bound_output(cap)) {
        drm_capture_release_frame(out_frame);
        cap->until = 0;
        return -1;
    }

    if (out_frame->num_planes > 1) {
        for (int j = 0; j < out_frame->num_planes; ++j) {
            if (out_frame->planes[j].has_zpos) continue;
            for (int k = 0; k < out_frame->num_planes; ++k) {
                CapturedPlane *p = &out_frame->planes[k];
                p->zpos = p->plane_type == 1 ? 0 : p->plane_type == 2 ? 2 : 1;
            }
            break;
        }
        qsort(out_frame->planes, (size_t)out_frame->num_planes, sizeof(CapturedPlane), cmp_planes_zpos);
    }
    return (out_frame->num_planes > 0) ? 0 : -1;
}

void drm_capture_release_frame(CapturedFrame *frame) {
    if (!frame) return;
    for (int i = 0; i < frame->num_planes; i++) {
        for (int k = 0; k < DECKREC_MAX_DMABUF_PLANES; k++) {
            if (frame->planes[i].fds[k] >= 0) {
                close(frame->planes[i].fds[k]);
                frame->planes[i].fds[k] = -1;
            }
        }
    }
    frame->num_planes = 0;
}
