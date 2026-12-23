import { cleanup, effect, MediaSession, type MediaSessionModule } from "nsh";

interface Transport {
  playing: () => boolean;
  toggle: () => void;
  rewind: () => void;
}

// The transport is application-wide. A late teardown of the previous preview
// must never clear the handlers for the file that replaced it.
let owner: object | null = null;

export function attachMediaSession(title: string, transport: Transport, session: MediaSessionModule = MediaSession) {
  const token = {};
  owner = token;
  const setPlaying = (play: boolean) => {
    if (owner === token && transport.playing() !== play) transport.toggle();
  };
  const release = () => {
    if (owner !== token) return;
    owner = null;
    try {
      for (const action of ["play", "pause", "stop"] as const) session.setActionHandler(action, null);
      session.playbackState = "none";
      session.metadata = null;
    } catch {
      // MediaSession may be disabled by the host.
    }
  };
  try {
    session.metadata = { title };
    session.setActionHandler("play", () => setPlaying(true));
    session.setActionHandler("pause", () => setPlaying(false));
    session.setActionHandler("stop", () => {
      setPlaying(false);
      if (owner === token) transport.rewind();
    });
  } catch {
    release();
  }
  return {
    update(playing: boolean) {
      if (owner !== token) return;
      try {
        session.playbackState = playing ? "playing" : "paused";
      } catch {
        release();
      }
    },
    release,
  };
}

export function bindPreviewMedia(title: () => string | null, transport: Transport) {
  effect(() => {
    const name = title();
    if (!name) return;
    const session = attachMediaSession(name, transport);
    cleanup(session.release);
    effect(() => session.update(transport.playing()));
  });
}
