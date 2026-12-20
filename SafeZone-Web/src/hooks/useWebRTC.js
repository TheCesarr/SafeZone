import { useRef, useState, useEffect } from 'react';
import { getUrl, getWsTicket, STUN_SERVERS, fetchIceServers } from '../utils/api';
import { getUserVolume } from '../utils/userVolumes';
import SoundManager from '../utils/SoundManager';
import toast from '../utils/toast';
import { NoiseSuppression } from '../audio/NoiseSuppression';
import { withOpusDtx, capVideoSenders } from '../utils/rtcTuning';

export const useWebRTC = (authState, uuid, roomWs, onMessageReceived, selectedInputId, selectedOutputId, audioSettings, keybinds = {}, isPTTMode = false) => {
    // Media & Connection Refs
    const localStream = useRef(null);
    const peerConnections = useRef({}); // { [uuid]: RTCPeerConnection }
    const remoteAudioRefs = useRef({}); // { [uuid]: [Audio, Audio] } -> Array of audio elements (Mic, ScreenAudio)
    const screenStreamRef = useRef(null);
    const cameraStreamRef = useRef(null);   // my camera (video only)
    const remoteCamIdsRef = useRef({});     // { [uuid]: stream id they announced as camera }
    const remoteVideoRef = useRef({});      // { [uuid]: { [streamId]: MediaStream } } every incoming video
    const everCamIdsRef = useRef(new Set()); // every stream id ever announced as a camera (never a screen)
    const activeUsersRef = useRef([]);
    const noiseSuppressionRef = useRef(null); // NoiseSuppression instance
    const processedStreamRef = useRef(null); // Noise-filtered MediaStream
    const [isNoiseCancelled, setIsNoiseCancelled] = useState(false);

    // Audio Analysis Refs
    const audioContextRef = useRef(null);
    const analyserRef = useRef(null);
    const animationFrameRef = useRef(null);

    // State
    const [canSpeak, setCanSpeak] = useState(true);
    const [isMuted, setIsMuted] = useState(false);
    const [isDeafened, setIsDeafened] = useState(false);
    const [isScreenSharing, setIsScreenSharing] = useState(false);
    const [isCameraOn, setIsCameraOn] = useState(false);
    const [localCameraStream, setLocalCameraStream] = useState(null);
    const [activeVoiceChannel, setActiveVoiceChannel] = useState(null);

    // SEPARATE STREAMS
    const [remoteStreams, setRemoteStreams] = useState({}); // { [uuid]: MediaStream } (Mic)
    const [remoteScreenStreams, setRemoteScreenStreams] = useState({}); // { [uuid]: MediaStream } (Screen)
    const [remoteCameraStreams, setRemoteCameraStreams] = useState({}); // { [uuid]: MediaStream } (Camera)

    // Incoming video is a camera when its stream id is the one that person announced, else a screen share.
    const routeVideo = (targetUuid) => {
        const all = Object.values(remoteVideoRef.current[targetUuid] || {});
        const camId = remoteCamIdsRef.current[targetUuid];
        const cam = all.find(st => st.id === camId) || null;
        const screen = [...all].reverse().find(st => !everCamIdsRef.current.has(st.id)) || null; // newest share wins
        const put = (setter, value) => setter(prev => {
            if ((prev[targetUuid] || null) === value) return prev;
            const next = { ...prev };
            if (value) next[targetUuid] = value; else delete next[targetUuid];
            return next;
        });
        put(setRemoteCameraStreams, cam);
        put(setRemoteScreenStreams, screen);
    };

    const [connectedUsers, setConnectedUsers] = useState([]);
    const [speakingUsers, setSpeakingUsers] = useState(new Set());

    // Voice States Map { [uuid]: { isMuted, isDeafened, isScreenSharing, isCameraOn } }
    const [voiceStates, setVoiceStates] = useState({});

    // What I tell the room about myself. Every change goes through here so no field
    // (camera included) is dropped by a message that only meant to change another.
    const myStateRef = useRef({ isMuted: false, isDeafened: false, isScreenSharing: false, isCameraOn: false });
    myStateRef.current = { isMuted, isDeafened, isScreenSharing, isCameraOn };
    const announceState = (patch = {}) => {
        const st = { ...myStateRef.current, ...patch };
        myStateRef.current = st;
        const myId = authState.user?.username || uuid.current;
        setVoiceStates(prev => ({ ...prev, [myId]: { ...st } }));
        sendSignal({
            type: 'user_state',
            is_muted: st.isMuted,
            is_deafened: st.isDeafened,
            is_screen_sharing: st.isScreenSharing,
            is_camera_on: st.isCameraOn,
            camera_stream_id: st.isCameraOn ? cameraStreamRef.current?.id || null : null,
        });
    };

    // --- MIC GATE ---
    // Single rule for whether the local mic is sent: not muted, not deafened, and
    // (in push-to-talk mode) the PTT key is held. Every place that touches the mic
    // goes through applyMic so mute/deafen/PTT/device changes can't override each other.
    const pttEnabled = !!(isPTTMode && keybinds.ptt);
    const pttEnabledRef = useRef(pttEnabled);
    pttEnabledRef.current = pttEnabled;
    const pttHeldRef = useRef(false);
    const micStateRef = useRef({ isMuted: false, isDeafened: false });
    const applyMic = (muted, deafened) => {
        if (!localStream.current) return;
        const open = !muted && !deafened && (!pttEnabledRef.current || pttHeldRef.current);
        localStream.current.getAudioTracks().forEach(t => t.enabled = open);
    };
    const setPttHeld = (held) => {
        pttHeldRef.current = held;
        applyMic(micStateRef.current.isMuted, micStateRef.current.isDeafened);
    };
    const [isGlobalPtt, setIsGlobalPtt] = useState(false);

    // STUN + TURN config for new peer connections (filled when joining voice)
    const iceConfigRef = useRef(STUN_SERVERS);

    // Helper: Send Signal via WebSocket
    const sendSignal = (data) => {
        if (roomWs.current?.readyState === WebSocket.OPEN) {
            const userId = authState.user?.username || uuid.current;
            const payload = data.type === 'offer' || data.type === 'answer' ? { ...data, sdp: withOpusDtx(data.sdp) } : data;
            roomWs.current.send(JSON.stringify({ ...payload, uuid: userId }));
        }
    }

    // --- SIGNAL HANDLING ---
    const handleVoiceMessage = async (event) => {
        const msg = JSON.parse(event.data);
        const myId = authState.user?.username || uuid.current;
        if (msg.target && msg.target !== myId) return;

        // Server removed our access (channel locked, role removed, kicked/banned)
        if (msg.type === 'access_revoked') {
            toast.error('Bu kanala erişimin kaldırıldı.');
            disconnectVoice();
            return;
        }

        if (msg.type === 'user_list') {
            setConnectedUsers(msg.users);
            activeUsersRef.current = msg.users;

            // Someone left: drop their connection, so if they come back their new offer
            // starts a fresh one instead of hitting the old, mismatched one
            const present = new Set(msg.users.map(u => u.uuid));
            Object.keys(peerConnections.current).forEach(id => { if (!present.has(id)) closePeer(id); });

            // Rebuild voice states from fresh user list — drops departed users' stale state
            const states = {};
            msg.users.forEach(u => {
                states[u.uuid] = { isMuted: u.is_muted, isDeafened: u.is_deafened, isScreenSharing: u.is_screen_sharing, isCameraOn: !!u.is_camera_on };
                const camId = u.is_camera_on ? u.camera_stream_id || null : null;
                if (camId) everCamIdsRef.current.add(camId);
                if (remoteCamIdsRef.current[u.uuid] !== camId) {
                    remoteCamIdsRef.current[u.uuid] = camId;
                    routeVideo(u.uuid);
                }
            });
            setVoiceStates(states);
        } else if (msg.type === 'chat' || msg.type === 'history') {
            if (onMessageReceived) onMessageReceived(msg);
        } else if (msg.type === 'user_state') {
            setVoiceStates(prev => ({
                ...prev,
                [msg.uuid]: { isMuted: msg.is_muted, isDeafened: msg.is_deafened, isScreenSharing: msg.is_screen_sharing, isCameraOn: !!msg.is_camera_on }
            }));
            // If user stopped screen sharing, remove their screen stream
            if (msg.is_screen_sharing === false) {
                setRemoteScreenStreams(prev => {
                    const next = { ...prev };
                    delete next[msg.uuid];
                    return next;
                });
            }
        } else if (msg.type === 'speaking') {
            if (msg.is_speaking) setSpeakingUsers(prev => new Set([...prev, msg.uuid]));
            else setSpeakingUsers(prev => { const n = new Set(prev); n.delete(msg.uuid); return n; });
        } else if (msg.type === 'system' && msg.action === 'please_offer') {
            startMeshConnection(msg.users || activeUsersRef.current);
        } else if (msg.type === 'offer') {
            if (msg.uuid === myId) return
            await handleOffer(msg)
        } else if (msg.type === 'answer') {
            const pc = peerConnections.current[msg.uuid];
            if (pc) await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp))
        } else if (msg.type === 'ice') {
            if (msg.uuid === myId) return
            const pc = peerConnections.current[msg.uuid];
            if (pc) try { await pc.addIceCandidate(new RTCIceCandidate(msg.candidate)) } catch { /* late/duplicate candidate */ }
        }
    }

    const connectingRef = useRef(null);

    const closeWebSocketAsync = (ws) => new Promise((resolve) => {
        if (!ws || ws.readyState === WebSocket.CLOSED) { resolve(); return; }
        ws.onclose = () => resolve();
        ws.close();
        // Safety timeout — don't hang longer than 1 second
        setTimeout(resolve, 1000);
    });

    // --- MAIN CONNECTION LOGIC ---
    const connectToRoom = async (channel, hasSpeakPermission = true) => {
        if (connectingRef.current === channel.id) return;
        if (activeVoiceChannel?.id === channel.id && roomWs.current?.readyState === WebSocket.OPEN) return;

        connectingRef.current = channel.id;

        // Wait for old WS to fully close before opening new one.
        // This ensures the server processes the disconnect BEFORE the new connection arrives,
        // preventing ghost/duplicate user entries.
        if (roomWs.current) {
            await closeWebSocketAsync(roomWs.current);
            roomWs.current = null;
        }

        if (activeVoiceChannel && channel.type === 'voice' && activeVoiceChannel.id !== channel.id) {
            disconnectVoice();
        }

        if (channel.type === 'voice') {
            await startVoiceMedia(channel, hasSpeakPermission);
        }

        if (connectingRef.current !== channel.id) return;

        const userId = authState.user?.username || uuid.current;
        // Get short-lived ticket instead of sending persistent token in URL
        const ticket = await getWsTicket(authState.token);
        const wsUrl = getUrl(`/ws/room/${channel.id}/${userId}?token=${encodeURIComponent(ticket)}`, 'ws');
        roomWs.current = new WebSocket(wsUrl);

        setVoiceStates({});

        roomWs.current.onopen = () => {
            if (channel.type === 'voice') announceState();
        }

        roomWs.current.onmessage = handleVoiceMessage;
    }

    const startVoiceMedia = async (channel, hasSpeakPermission) => {
        try {
            // Get TURN credentials before any peer connection is created
            if (authState.token) iceConfigRef.current = await fetchIceServers(authState.token);

            // No SPEAK permission: join as a listener (no mic, shown as muted)
            setCanSpeak(hasSpeakPermission);
            let mutedNow = isMuted;
            if (!hasSpeakPermission) {
                mutedNow = true;
                setIsMuted(true);
                micStateRef.current = { ...micStateRef.current, isMuted: true };
                myStateRef.current = { ...myStateRef.current, isMuted: true }; // onopen announces this
            }

            let stream;
            if (hasSpeakPermission) {
                stream = await navigator.mediaDevices.getUserMedia({
                    audio: {
                        deviceId: selectedInputId && selectedInputId !== 'default' ? { exact: selectedInputId } : undefined,
                        echoCancellation: audioSettings?.echoCancellation ?? true,
                        noiseSuppression: audioSettings?.noiseSuppression ?? true,
                        autoGainControl: audioSettings?.autoGainControl ?? true
                    },
                    video: false // Initial connection is AUDIO ONLY. Video/Screen added later.
                });
            } else {
                stream = new MediaStream(); // listeners send nothing
            }

            localStream.current = stream;
            setActiveVoiceChannel(channel);

            if (hasSpeakPermission) {
                applyMic(mutedNow, isDeafened);

                if (isNoiseCancelled) {
                    try {
                        const ns = new NoiseSuppression();
                        const processed = await ns.init(stream);
                        if (processed && processed !== stream) {
                            noiseSuppressionRef.current = ns;
                            processedStreamRef.current = processed;
                            console.log('[useWebRTC] RNNoise noise suppression active');
                        }
                    } catch (e) {
                        console.error('[useWebRTC] Failed to init noise suppression:', e);
                    }
                }

                setupVoiceActivityDetection(stream);
            }

            SoundManager.playJoin();
        } catch (e) {
            toast.error("Mikrofon izni gerekli.");
            console.error(e);
        }
    }

    const disconnectVoice = () => {
        connectingRef.current = null;
        if (roomWs.current) roomWs.current.close();

        Object.values(peerConnections.current).forEach(pc => pc.close());
        peerConnections.current = {};

        // Stop Audio Elements
        Object.values(remoteAudioRefs.current).forEach(audioArray => {
            if (Array.isArray(audioArray)) {
                audioArray.forEach(el => {
                    if (!el) return; // an element that already left the page
                    el.srcObject = null;
                    el.pause();
                });
            }
        });
        remoteAudioRefs.current = {};

        if (localStream.current) {
            localStream.current.getTracks().forEach(t => t.stop());
            localStream.current = null;
        }
        if (screenStreamRef.current) {
            screenStreamRef.current.getTracks().forEach(t => t.stop());
            screenStreamRef.current = null;
        }
        if (cameraStreamRef.current) {
            cameraStreamRef.current.getTracks().forEach(t => t.stop());
            cameraStreamRef.current = null;
        }
        remoteCamIdsRef.current = {};
        remoteVideoRef.current = {};
        everCamIdsRef.current = new Set();

        setRemoteStreams({});
        setRemoteScreenStreams({});
        setRemoteCameraStreams({});
        setLocalCameraStream(null);
        setIsCameraOn(false);
        setActiveVoiceChannel(null);
        setConnectedUsers([]);
        setIsMuted(false);
        setIsDeafened(false);
        setIsScreenSharing(false);

        if (animationFrameRef.current) {
            cancelAnimationFrame(animationFrameRef.current);
            animationFrameRef.current = null;
        }
        analyserRef.current = null;
        setSpeakingUsers(new Set());
        SoundManager.playLeave();

        if (noiseSuppressionRef.current) {
            noiseSuppressionRef.current.destroy();
            noiseSuppressionRef.current = null;
            processedStreamRef.current = null;
        }
    }

    // --- WebRTC PEER HANDLING ---
    const createPC = (targetUuid) => {
        const pc = new RTCPeerConnection(iceConfigRef.current);
        // Long sessions: refresh TURN credentials in the background for later peers
        if (authState.token) fetchIceServers(authState.token).then(cfg => { iceConfigRef.current = cfg; });

        // Add Local MIC
        const audioStream = localStream.current ? (processedStreamRef.current || localStream.current) : null;
        const micTracks = audioStream ? audioStream.getAudioTracks() : [];
        micTracks.forEach(track => pc.addTrack(track, audioStream));
        // Listener without a mic: still ask for audio, otherwise an offer from us has
        // no audio section and we would hear nobody
        if (!micTracks.length) pc.addTransceiver('audio', { direction: 'recvonly' });

        // Add Local SCREEN (if already sharing when new user joins)
        if (screenStreamRef.current) {
            screenStreamRef.current.getTracks().forEach(track => pc.addTrack(track, screenStreamRef.current));
        }
        // Add Local CAMERA (if already on when new user joins)
        if (cameraStreamRef.current) {
            cameraStreamRef.current.getVideoTracks().forEach(track => pc.addTrack(track, cameraStreamRef.current));
        }
        capVideoSenders(pc, screenStreamRef.current, cameraStreamRef.current);

        pc.ontrack = (event) => {
            const stream = event.streams[0];
            const track = event.track;

            if (track.kind === 'audio') {
                // Check if this stream has video tracks (Screen Share)
                // If it has video, it's screen share audio, so we ignore it for 'remoteStreams' (Mic).
                // The <video> element in VoiceRoom will play this audio.
                if (stream.getVideoTracks().length > 0) return;

                // Web Audio API Amplification (Support up to 200% / 2.0 Gain)
                let finalStream = stream;
                try {
                    const ctx = new (window.AudioContext || window.webkitAudioContext)();
                    const source = ctx.createMediaStreamSource(stream);
                    const gainNode = ctx.createGain();
                    const destination = ctx.createMediaStreamDestination();

                    source.connect(gainNode);
                    gainNode.connect(destination);
                    // The level this person was last set to
                    gainNode.gain.value = getUserVolume(targetUuid);

                    // Chromium Bug Workaround: keep raw stream active via muted audio element
                    const dummyAudio = new Audio();
                    dummyAudio.srcObject = stream;
                    dummyAudio.muted = true;
                    dummyAudio.play().catch(() => { });

                    pc._audioCtx = ctx;
                    pc._gainNode = gainNode;
                    pc._dummyAudio = dummyAudio;

                    finalStream = destination.stream;
                } catch (e) {
                    console.error("Web Audio API Amplification Failed:", e);
                }

                // Update React State so <App /> can render <audio>
                setRemoteStreams(prev => ({ ...prev, [targetUuid]: finalStream }));
            } else if (track.kind === 'video') {
                // Camera or screen share: decided by the stream id they announced (see routeVideo)
                remoteVideoRef.current[targetUuid] = { ...(remoteVideoRef.current[targetUuid] || {}), [stream.id]: stream };
                routeVideo(targetUuid);
            }

            // Handle stream removal
            stream.onremovetrack = () => {
                // Check if tracks are empty
                if (stream.getTracks().length === 0) {
                    if (remoteVideoRef.current[targetUuid]?.[stream.id]) {
                        const rest = { ...remoteVideoRef.current[targetUuid] };
                        delete rest[stream.id];
                        remoteVideoRef.current[targetUuid] = rest;
                        routeVideo(targetUuid);
                    }
                    setRemoteStreams(prev => {
                        const next = { ...prev };
                        if (next[targetUuid]?.id === stream.id) delete next[targetUuid];
                        return next;
                    });
                    setRemoteScreenStreams(prev => {
                        const next = { ...prev };
                        if (next[targetUuid]?.id === stream.id) delete next[targetUuid];
                        return next;
                    });
                }
            };
        }

        pc.onicecandidate = (event) => {
            if (event.candidate) sendSignal({ type: 'ice', candidate: event.candidate, target: targetUuid });
        }

        // Fix 3: Detect failed ICE connections and trigger renegotiation
        pc.oniceconnectionstatechange = () => {
            const state = pc.iceConnectionState;
            console.log(`[WebRTC] ICE state for ${targetUuid}:`, state);
            // Video added before negotiation may only become limitable once connected
            if (state === 'connected') capVideoSenders(pc, screenStreamRef.current, cameraStreamRef.current);
            if (state === 'failed' || state === 'disconnected') {
                console.warn(`[WebRTC] Connection to ${targetUuid} ${state}. Tearing down for renegotiation.`);
                pc.close();
                delete peerConnections.current[targetUuid];
                // Trigger fresh offer after short delay
                setTimeout(() => {
                    const user = activeUsersRef.current.find(u => u.uuid === targetUuid);
                    if (user && localStream.current) {
                        const newPc = createPC(targetUuid);
                        newPc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true })
                            .then(offer => newPc.setLocalDescription(offer).then(() => {
                                sendSignal({ type: 'offer', sdp: offer, target: targetUuid });
                            }))
                            .catch(() => { });
                    }
                }, 2000);
            }
        };

        peerConnections.current[targetUuid] = pc;
        return pc;
    }

    // Close one peer's connection and forget their streams
    const closePeer = (id) => {
        const pc = peerConnections.current[id];
        if (!pc) return;
        try { pc.close(); } catch { /* already closed */ }
        pc._audioCtx?.close?.().catch(() => { });
        if (pc._dummyAudio) pc._dummyAudio.srcObject = null;
        delete peerConnections.current[id];
        delete remoteVideoRef.current[id];
        delete remoteCamIdsRef.current[id];
        const drop = prev => {
            if (!(id in prev)) return prev;
            const next = { ...prev };
            delete next[id];
            return next;
        };
        setRemoteStreams(drop);
        setRemoteScreenStreams(drop);
        setRemoteCameraStreams(drop);
    };

    const handleOffer = async (msg) => {
        const senderUuid = msg.uuid;
        let pc = peerConnections.current[senderUuid];
        if (!pc) pc = createPC(senderUuid);
        try {
            await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        } catch (e) {
            // An offer from a new session of theirs (rejoined, reloaded) doesn't fit the old
            // connection: start over with a fresh one
            console.warn(`[WebRTC] Offer from ${senderUuid} didn't fit the existing connection, recreating.`, e?.name);
            closePeer(senderUuid);
            pc = createPC(senderUuid);
            await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        }
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendSignal({ type: 'answer', sdp: answer, target: senderUuid });
    }

    const startMeshConnection = async (users) => {
        if (!users) return;
        const myId = authState.user?.username || uuid.current;
        for (const user of users) {
            if (user.uuid === myId) continue;
            if (peerConnections.current[user.uuid]) continue;

            const pc = createPC(user.uuid);
            try {
                const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
                await pc.setLocalDescription(offer);
                sendSignal({ type: 'offer', sdp: offer, target: user.uuid });
            } catch { /* peer left meanwhile; the renegotiation loop retries */ }
        }
    }

    // Fix 3: Renegotiation interval — ensures all users in room have active connections
    useEffect(() => {
        if (!activeVoiceChannel) return;
        const interval = setInterval(async () => {
            if (!localStream.current || !roomWs.current || roomWs.current.readyState !== WebSocket.OPEN) return;
            const myId = authState.user?.username || uuid.current;
            for (const user of activeUsersRef.current) {
                if (user.uuid === myId) continue;
                const pc = peerConnections.current[user.uuid];
                const needsOffer = !pc || pc.connectionState === 'failed' || pc.iceConnectionState === 'failed';
                if (needsOffer) {
                    console.log(`[WebRTC] Renegotiation: offering to missing peer ${user.uuid}`);
                    const newPc = createPC(user.uuid);
                    try {
                        const offer = await newPc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
                        await newPc.setLocalDescription(offer);
                        sendSignal({ type: 'offer', sdp: offer, target: user.uuid });
                    } catch { /* retried on the next tick */ }
                }
            }
        }, 7000); // Check every 7 seconds
        return () => clearInterval(interval);
        // Restarts only when the channel changes; everything else it reads is a ref or stable per session
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeVoiceChannel]);

    // --- DEVICE CHANGE EFFECTS ---
    useEffect(() => {
        if (activeVoiceChannel && localStream.current) {
            console.log("Switching Input Device to:", selectedInputId);
            // Stop old tracks (MIC only)
            localStream.current.getAudioTracks().forEach(t => t.stop());

            navigator.mediaDevices.getUserMedia({
                audio: {
                    deviceId: selectedInputId && selectedInputId !== 'default' ? { exact: selectedInputId } : undefined,
                    echoCancellation: audioSettings?.echoCancellation ?? true,
                    noiseSuppression: audioSettings?.noiseSuppression ?? true,
                    autoGainControl: audioSettings?.autoGainControl ?? true
                },
                video: false
            }).then(stream => {
                localStream.current = stream;
                applyMic(isMuted, isDeafened);

                // Replace tracks in PeerConnections
                Object.values(peerConnections.current).forEach(pc => {
                    const sender = pc.getSenders().find(s => s.track && s.track.kind === 'audio');
                    if (sender) {
                        sender.replaceTrack(stream.getAudioTracks()[0]);
                    }
                });
                setupVoiceActivityDetection(stream);
            }).catch(e => console.error("Failed to switch input device", e));
        }
        // Only a device / audio-settings change re-opens the mic (joining sets it up itself)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedInputId, audioSettings]);

    useEffect(() => {
        if (selectedOutputId) {
            Object.values(remoteAudioRefs.current).forEach(audioArray => {
                if (Array.isArray(audioArray)) {
                    audioArray.forEach(audio => {
                        if (audio?.setSinkId) audio.setSinkId(selectedOutputId).catch(console.error);
                    });
                }
            });
        }
    }, [selectedOutputId]);

    // --- VOICE ACTIVITY DETECTION (VAD) ---
    const setupVoiceActivityDetection = (stream) => {
        try {
            // Stop any existing animation loop before starting a new one
            if (animationFrameRef.current) {
                cancelAnimationFrame(animationFrameRef.current);
                animationFrameRef.current = null;
            }

            if (!audioContextRef.current) {
                audioContextRef.current = new (window.AudioContext || window.webkitAudioContext)();
            }
            const audioContext = audioContextRef.current;

            if (!analyserRef.current) {
                analyserRef.current = audioContext.createAnalyser();
                analyserRef.current.fftSize = 512;
                analyserRef.current.smoothingTimeConstant = 0.8;
            }
            const analyser = analyserRef.current;

            // Disconnect old source before connecting a new one to prevent stacking
            if (analyserRef.current._source) {
                try { analyserRef.current._source.disconnect(); } catch { /* already disconnected */ }
            }
            const source = audioContext.createMediaStreamSource(stream);
            analyserRef.current._source = source;
            source.connect(analyser);

            const bufferLength = analyser.frequencyBinCount;
            const dataArray = new Uint8Array(bufferLength);
            let isSpeakingLocal = false;

            const update = () => {
                if (!analyserRef.current) return;
                analyser.getByteFrequencyData(dataArray);
                const avg = dataArray.reduce((a, b) => a + b) / bufferLength;
                const THRESHOLD = 30;
                const SILENCE = 15;

                if (avg > THRESHOLD && !isSpeakingLocal) {
                    isSpeakingLocal = true;
                    const effectiveUuid = authState.user?.username || uuid.current;
                    setSpeakingUsers(prev => new Set([...prev, effectiveUuid]));
                    sendSignal({ type: 'speaking', is_speaking: true });
                } else if (avg < SILENCE && isSpeakingLocal) {
                    isSpeakingLocal = false;
                    const effectiveUuid = authState.user?.username || uuid.current;
                    setSpeakingUsers(prev => {
                        const n = new Set(prev); n.delete(effectiveUuid); return n;
                    });
                    sendSignal({ type: 'speaking', is_speaking: false });
                }
                animationFrameRef.current = requestAnimationFrame(update);
            }
            update();
        } catch (e) { console.error("VAD Error", e); }
    }

    // --- CONTROLS ---
    const toggleMute = () => {
        if (!canSpeak) return;
        if (isDeafened) {
            // Clicking the mic while deafened turns sound and mic back on (it used to do nothing)
            toggleDeafen();
            if (isMuted) {
                setIsMuted(false);
                applyMic(false, false);
                announceState({ isMuted: false });
            }
            return;
        }
        const newMuted = !isMuted;
        setIsMuted(newMuted);
        SoundManager.playMute(newMuted);
        applyMic(newMuted, isDeafened);
        announceState({ isMuted: newMuted });
    }

    const toggleDeafen = () => {
        const newDeafened = !isDeafened;
        setIsDeafened(newDeafened);
        SoundManager.playDeafen(newDeafened);

        Object.values(remoteAudioRefs.current).forEach(audioArray => {
            if (Array.isArray(audioArray)) {
                audioArray.forEach(a => { if (a) a.muted = newDeafened; });
            }
        });

        applyMic(isMuted, newDeafened);
        announceState({ isDeafened: newDeafened });
    }

    // --- SCREEN SHARE ---
    const [screenSources, setScreenSources] = useState([]); // List of picker sources

    // Step 1: Open picker — fetch sources from Electron and store them (VoiceRoom renders the modal)
    const startScreenShare = async () => {
        if (window.SAFEZONE_API?.getSources) {
            // Electron: get sources with thumbnails for the picker modal
            try {
                const sources = await window.SAFEZONE_API.getSources();
                setScreenSources(sources); // VoiceRoom will render picker modal
            } catch (e) {
                console.error('getSources error:', e);
            }
            return; // Wait for user selection
        }
        // Browser fallback: direct getDisplayMedia
        await startScreenShareWithSource(null);
    };

    // Step 2: User selected a source in the picker — actually capture it
    const startScreenShareWithSource = async (sourceId) => {
        setScreenSources([]); // Close picker
        try {
            let stream;
            if (sourceId && window.SAFEZONE_API?.getSources) {
                // Electron path: use chromeMediaSourceId (bypasses getDisplayMedia handler cleanly)
                stream = await navigator.mediaDevices.getUserMedia({
                    audio: {
                        mandatory: {
                            chromeMediaSource: 'desktop'
                        }
                    },
                    video: {
                        mandatory: {
                            chromeMediaSource: 'desktop',
                            chromeMediaSourceId: sourceId,
                            // No minimum: a small window is sent at its own size, not upscaled
                            maxWidth: 1920,
                            maxHeight: 1080,
                            maxFrameRate: 30,
                        }
                    }
                });
            } else {
                // Browser fallback
                stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
            }

            screenStreamRef.current = stream;
            stream.getVideoTracks()[0].onended = () => stopScreenShare();

            const promises = Object.entries(peerConnections.current).map(async ([targetUuid, pc]) => {
                stream.getTracks().forEach(track => {
                    pc.addTrack(track, stream);
                });
                capVideoSenders(pc, stream, cameraStreamRef.current);
                const offer = await pc.createOffer();
                await pc.setLocalDescription(offer);
                sendSignal({ type: 'offer', sdp: offer, target: targetUuid });
            });
            await Promise.all(promises);

            setIsScreenSharing(true);
            SoundManager.playScreenShare(true);
            announceState({ isScreenSharing: true });
        } catch (e) {
            console.error('Screen Share Error:', e);
        }
    };


    const stopScreenShare = async () => {
        if (!screenStreamRef.current) return;

        const screenTracks = screenStreamRef.current.getTracks();

        // Replace each screen track with null in all senders
        // (replaceTrack keeps the m= SDP line intact → audio mid never shifts → voice stays working)
        await Promise.all(
            Object.values(peerConnections.current).map(async (pc) => {
                const senders = pc.getSenders();
                const replacePromises = senders
                    .filter(s => s.track && screenTracks.includes(s.track))
                    .map(s => {
                        try { return s.replaceTrack(null); } catch { return Promise.resolve(); }
                    });
                await Promise.all(replacePromises);
            })
        );

        // Stop and clear the local screen stream
        screenTracks.forEach(t => t.stop());
        screenStreamRef.current = null;

        // No renegotiation needed — replaceTrack(null) doesn't change SDP structure.
        // Sending user_state is enough for peers to know sharing stopped.
        setIsScreenSharing(false);
        SoundManager.playScreenShare(false);
        announceState({ isScreenSharing: false });
    }

    // --- CAMERA ---
    const cameraBusyRef = useRef(false);
    const startCamera = async () => {
        if (cameraStreamRef.current || cameraBusyRef.current) return;
        cameraBusyRef.current = true;
        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } },
                audio: false,
            });
            if (!roomWs.current) { stream.getTracks().forEach(t => t.stop()); return; } // left meanwhile
            cameraStreamRef.current = stream;
            stream.getVideoTracks()[0].onended = () => stopCamera(); // unplugged / taken by another app
            setLocalCameraStream(stream);
            setIsCameraOn(true);
            // Tell the room which stream is the camera before the tracks reach them
            announceState({ isCameraOn: true });
            await Promise.all(Object.entries(peerConnections.current).map(async ([targetUuid, pc]) => {
                stream.getVideoTracks().forEach(track => pc.addTrack(track, stream));
                capVideoSenders(pc, screenStreamRef.current, stream);
                const offer = await pc.createOffer();
                await pc.setLocalDescription(offer);
                sendSignal({ type: 'offer', sdp: offer, target: targetUuid });
            }));
        } catch (e) {
            console.error('Camera Error:', e);
            const denied = e?.name === 'NotAllowedError' || e?.name === 'SecurityError';
            const missing = e?.name === 'NotFoundError' || e?.name === 'OverconstrainedError';
            const busy = e?.name === 'NotReadableError';
            toast.error(denied ? 'Kamera izni verilmedi.' : missing ? 'Kamera bulunamadı.' : busy ? 'Kamera başka bir uygulama tarafından kullanılıyor.' : 'Kamera açılamadı.');
        } finally {
            cameraBusyRef.current = false;
        }
    };

    const stopCamera = async () => {
        const stream = cameraStreamRef.current;
        if (!stream) return;
        const tracks = stream.getTracks();
        // Same as screen share: replaceTrack(null) keeps the SDP as it is
        await Promise.all(Object.values(peerConnections.current).map(pc => Promise.all(
            pc.getSenders().filter(snd => snd.track && tracks.includes(snd.track))
                .map(snd => snd.replaceTrack(null).catch(() => { }))
        )));
        tracks.forEach(t => t.stop());
        cameraStreamRef.current = null;
        setLocalCameraStream(null);
        setIsCameraOn(false);
        announceState({ isCameraOn: false });
    };

    // --- PTT + GLOBAL HOTKEYS ---
    micStateRef.current = { isMuted, isDeafened };

    // Entering a voice channel or switching PTT on/off: in PTT mode the mic starts
    // closed and only opens while the key is held.
    useEffect(() => {
        pttHeldRef.current = false;
        applyMic(micStateRef.current.isMuted, micStateRef.current.isDeafened);
    }, [activeVoiceChannel, pttEnabled]);

    // System-wide PTT (Electron + uiohook): works while a game is in front.
    useEffect(() => {
        const api = window.SAFEZONE_API;
        if (!activeVoiceChannel || !pttEnabled || !api?.setGlobalPttKey) {
            setIsGlobalPtt(false);
            return;
        }
        let cancelled = false;
        api.setGlobalPttKey(keybinds.ptt).then(ok => { if (!cancelled) setIsGlobalPtt(!!ok); });
        const offDown = api.onPttDown(() => {
            // Typing in our own chat box (e.g. PTT on Space) must not open the mic
            if (document.hasFocus()) {
                const tag = document.activeElement?.tagName;
                if (tag === 'INPUT' || tag === 'TEXTAREA') return;
            }
            setPttHeld(true);
        });
        const offUp = api.onPttUp(() => setPttHeld(false));
        return () => {
            cancelled = true;
            offDown();
            offUp();
            api.setGlobalPttKey(null);
            setIsGlobalPtt(false);
            setPttHeld(false);
        };
    }, [activeVoiceChannel, pttEnabled, keybinds.ptt]); // eslint-disable-line react-hooks/exhaustive-deps

    // In-window shortcuts. PTT is handled here only when the global hook isn't active.
    useEffect(() => {
        if (!activeVoiceChannel) return;

        const handleKeyDown = (e) => {
            // Skip if user is typing in an input/textarea
            const tag = document.activeElement?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA') return;

            // PTT: hold to talk
            if (pttEnabled && e.code === keybinds.ptt) {
                if (!e.repeat && !isGlobalPtt) setPttHeld(true);
                return;
            }

            // Mute shortcut
            if (keybinds.mute && e.code === keybinds.mute) {
                toggleMute();
                return;
            }

            // Deafen shortcut
            if (keybinds.deafen && e.code === keybinds.deafen) {
                toggleDeafen();
            }
        };

        const handleKeyUp = (e) => {
            if (pttEnabled && !isGlobalPtt && e.code === keybinds.ptt) setPttHeld(false);
        };

        // Without the global hook, a key held while switching windows never sends
        // keyup: close the mic when the window loses focus so it can't stay open.
        const handleBlur = () => {
            if (pttEnabled && !isGlobalPtt) setPttHeld(false);
        };

        window.addEventListener('keydown', handleKeyDown);
        window.addEventListener('keyup', handleKeyUp);
        window.addEventListener('blur', handleBlur);
        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            window.removeEventListener('keyup', handleKeyUp);
            window.removeEventListener('blur', handleBlur);
        };
    }, [activeVoiceChannel, pttEnabled, isGlobalPtt, keybinds, isMuted, isDeafened]); // eslint-disable-line react-hooks/exhaustive-deps


    return {
        activeVoiceChannel,
        connectedUsers,
        speakingUsers,
        voiceStates,
        canSpeak,
        isMuted,
        isDeafened,
        isScreenSharing,
        isPTTMode,
        isGlobalPtt,
        remoteStreams,      // Microphone Streams { [userId]: MediaStream }
        remoteScreenStreams,// Screen Streams
        remoteCameraStreams,// Camera Streams
        isCameraOn,
        localCameraStream,
        startCamera,
        stopCamera,
        setConnectedUsers,
        setVoiceStates,
        setSpeakingUsers,
        setRemoteStreams,

        connectToRoom,
        disconnectVoice,
        toggleMute,
        toggleDeafen,
        handleOffer,
        createPC,
        startMeshConnection,
        startScreenShare,
        startScreenShareWithSource,
        stopScreenShare,

        peerConnections,
        remoteAudioRefs,
        screenStreamRef,
        screenSources,
        setScreenSources,

        isNoiseCancelled,
        toggleNoiseCancellation: async () => {
            const newState = !isNoiseCancelled;
            setIsNoiseCancelled(newState);
            if (localStream.current) {
                localStream.current.getAudioTracks().forEach(track => {
                    track.applyConstraints({
                        noiseSuppression: newState,
                        echoCancellation: newState,
                        autoGainControl: newState
                    }).catch(e => console.warn("Noise cancellation constraint failed:", e));
                });
            }
            // Persist setting if needed, but for now just state
        }
    };
}

