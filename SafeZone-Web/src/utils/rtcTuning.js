// Bandwidth tuning for voice and video. Voice rooms are peer-to-peer: everything you send
// goes once to every other person in the room, so these limits matter.

// Opus "usedtx=1": the other side stops sending audio packets while it is silent or muted,
// instead of streaming silence all the time. The flag in the SDP *we* send tells the
// *remote* encoder, so only outgoing offers/answers need it.
export function withOpusDtx(desc) {
    if (!desc?.sdp) return desc;
    const m = desc.sdp.match(/a=rtpmap:(\d+) opus\/48000/i);
    if (!m) return desc;
    const fmtp = new RegExp(`a=fmtp:${m[1]} [^\\r\\n]*`);
    const sdp = desc.sdp.replace(fmtp, (line) => (/usedtx=/.test(line) ? line : `${line};usedtx=1`));
    return { type: desc.type, sdp };
}

// Upper limits per outgoing video stream (the encoder still goes lower on a weak link).
// Without them Chromium may spend several Mbit/s on a 1080p screen share per viewer.
export const VIDEO_LIMITS = {
    screen: { maxBitrate: 2_000_000, maxFramerate: 30 },
    camera: { maxBitrate: 800_000, maxFramerate: 30 },
};

/** Applies VIDEO_LIMITS to this connection's screen / camera senders. Safe to call repeatedly. */
export function capVideoSenders(pc, screenStream, cameraStream) {
    if (!pc?.getSenders) return;
    for (const sender of pc.getSenders()) {
        const track = sender.track;
        if (!track || track.kind !== 'video') continue;
        const kind = screenStream?.getVideoTracks().includes(track) ? 'screen'
            : cameraStream?.getVideoTracks().includes(track) ? 'camera' : null;
        if (!kind) continue;
        const params = sender.getParameters();
        if (!params.encodings?.length) continue; // not negotiated yet: called again once connected
        const limit = VIDEO_LIMITS[kind];
        const enc = params.encodings[0];
        if (enc.maxBitrate === limit.maxBitrate && enc.maxFramerate === limit.maxFramerate) continue;
        enc.maxBitrate = limit.maxBitrate;
        enc.maxFramerate = limit.maxFramerate;
        sender.setParameters(params).catch(() => { /* connection closing; nothing to limit */ });
    }
}
