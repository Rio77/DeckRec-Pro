/* CPU-only checks for the display guard, using the same C helpers as capture. */
#include "../engine/drm_capture.c"
#include <assert.h>

int main(void) {
    unsigned char a[128] = {0}, b[128] = {0};
    drmModePropertyBlobRes original = {.id=1, .length=128, .data=a};
    drmModePropertyBlobRes reconnect = {.id=2, .length=128, .data=b};
    assert(same_monitor(&original, &reconnect));
    b[12] = 1;
    assert(!same_monitor(&original, &reconnect));
    assert(!same_monitor(&original, NULL));
    reconnect.length = 64;
    assert(!same_monitor(NULL, &reconnect));
    assert(!display_wait_expired(0, 9000000000ULL));
    assert(!display_wait_expired(1, 2000000001ULL));
    assert(display_wait_expired(1, 5000000001ULL));
    assert(display_wait_expired(1, 6000000001ULL));
    CapturedPlane planes[3] = {{.zpos=1,.plane_id=5},{.zpos=0,.plane_id=9},{.zpos=1,.plane_id=3}};
    qsort(planes, 3, sizeof(*planes), cmp_planes_zpos);
    assert(planes[0].plane_id == 9 && planes[1].plane_id == 3);
    puts("Display identity, recovery deadline and plane order passed");
}
