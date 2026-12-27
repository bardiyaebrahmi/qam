/**
 * Deployment settings. This is the only file you should need to edit.
 */
export const CONFIG = {
  /**
   * Passed straight to `new Peer(...)`. Leave as-is to use PeerJS's free public
   * signaling server and its default STUN/TURN servers.
   *
   * To add your own TURN server (helps on strict networks), for example:
   *   config: { iceServers: [
   *     { urls: 'stun:stun.l.google.com:19302' },
   *     { urls: 'turn:your.turn.host:3478', username: 'u', credential: 'p' },
   *   ] }
   */
  peer: { debug: 1 },

  /** Prefix that keeps our room IDs from colliding with other PeerJS apps. */
  peerIdPrefix: 'wparty-v1-',
};
