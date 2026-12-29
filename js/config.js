// Signaling: {} uses the free public PeerJS server. For your own PeerServer:
// {host:'peer.example.com', port:443, path:'/', secure:true}
export const SIGNAL = {};
// No Google STUN. Add a TURN server here if direct connections fail:
// {urls:'turn:turn.example.com:443?transport=tcp', username:'u', credential:'p'}
export const ICE = { iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] };
