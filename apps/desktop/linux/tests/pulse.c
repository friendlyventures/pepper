// The test runner supplies a private Pulse server with a null speaker
// and a synthetic microphone looped back from it. Never use real devices.
#include "../../windows/transport/src/linux/pulse.c"
#include <assert.h>

int main(void) {
    const char *server = getenv("PULSE_SERVER");
    assert(server && !strncmp(server, "unix:/", 6));
    int sockets[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) == 0);
    // Reserve the same inherited descriptors as Electron. The child
    // process starts without any other inherited application handles.
    int fd = sockets[0] == 4 ? 4 : 3;
    assert(dup2(sockets[0], fd) == fd);
    int copy = pepper_media_socket(fd);
    assert(copy >= 5 && (fcntl(copy, F_GETFD) & FD_CLOEXEC));
    assert(pepper_media_socket(1) == -1);
    char byte;
    assert(write(sockets[1], "a", 1) == 1 && read(copy, &byte, 1) == 1 && byte == 'a');
    close(copy);
    if (fd != sockets[0]) close(fd);
    close(sockets[0]);
    close(sockets[1]);

    Audio *a = pepper_pcm_open(1);
    assert(a && !strcmp(a->source, "pepper_test") && !strcmp(a->sink, "pepper_out"));
    assert(!a->mic);
    assert(pepper_pcm_list(a) == 1 && pepper_pcm_label(a, 0));
    assert(!pepper_pcm_select(a, 2));
    assert(pepper_pcm_input(a, 1));
    int hits = 0;
    for (int tick = 0; tick < 1500 && hits < 800; tick++) {
        assert(pepper_pcm_step(a));
        int16_t buffer[FRAME * 3 / 2];
        int space = pepper_pcm_space(a);
        assert(space >= 0 && space <= (int)FRAME / 2);
        for (int i = 0; i < space; ++i) buffer[i] = (i / 20) % 2 ? 3000 : -3000;
        if (space) assert(pepper_pcm_write(a, buffer, space));
        int n = pepper_pcm_read(a, buffer, FRAME * 3 / 2);
        assert(n >= 0 || n == -2);
        for (int i = 0; i < n; ++i) hits += abs(buffer[i]) > 200;
        usleep(2000);
    }
    assert(hits >= 800);
    assert(pepper_pcm_input(a, 0) && !a->mic);
    assert(!pepper_pcm_read(a, NULL, 0));
    pepper_pcm_clear(a);
    assert(pepper_pcm_input(a, 1));
    pepper_pcm_close(a);
    puts("Pulse synthetic loopback, mute, and re-open passed");
}
