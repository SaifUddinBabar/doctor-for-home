"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type {
  ConnectionDisconnectedReason,
  ConnectionState,
  IAgoraRTCClient,
  IAgoraRTCRemoteUser,
  ICameraVideoTrack,
  IMicrophoneAudioTrack,
} from "agora-rtc-sdk-ng";

export interface ConsultationRoomProps {
  appointmentId: string;
  appointmentType: string;
  scheduledDate: string;
  scheduledTime: string;
  currentUserName: string;
  currentUserRole: "Doctor" | "Patient";
  otherParticipantName: string;
  otherParticipantRole: "Doctor" | "Patient";
  doctorSpecialization: string;
  dashboardHref: string;
}

interface TokenResponse {
  appId: string;
  channelName: string;
  uid: number;
  token: string;
  expiresIn: number;
}

type RoomPhase =
  | "initializing"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "ended"
  | "error";

function classifyMediaError(
  kind: "camera" | "microphone",
  err: unknown
): string {
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code?: unknown }).code)
      : "";
  const name =
    typeof err === "object" && err !== null && "name" in err
      ? String((err as { name?: unknown }).name)
      : "";
  const message = err instanceof Error ? err.message.toLowerCase() : "";

  const label = kind === "camera" ? "Camera" : "Microphone";

  if (
    code === "PERMISSION_DENIED" ||
    name === "NotAllowedError" ||
    name === "PermissionDeniedError" ||
    message.includes("permission") ||
    message.includes("denied")
  ) {
    return `${label} permission was denied. Please allow ${kind} access in your browser settings and retry.`;
  }
  if (
    code === "DEVICE_NOT_FOUND" ||
    name === "NotFoundError" ||
    name === "DevicesNotFoundError"
  ) {
    return `No ${kind} device was detected on your device.`;
  }
  if (
    code === "NOT_READABLE" ||
    name === "NotReadableError" ||
    name === "TrackStartError"
  ) {
    return `Your ${kind} appears to be in use by another application.`;
  }
  return `Unable to access your ${kind}. Please check your device settings.`;
}

function classifyAgoraError(err: unknown): string {
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code?: unknown }).code)
      : "";

  if (code === "TOKEN_EXPIRE" || code === "INVALID_TOKEN") {
    return "Your video session token has expired or is invalid. Please rejoin the consultation.";
  }
  if (code === "UID_CONFLICT") {
    return "You joined this consultation from another tab or device.";
  }
  if (
    code === "NETWORK_ERROR" ||
    code === "NETWORK_TIMEOUT" ||
    code === "CAN_NOT_GET_GATEWAY_SERVER" ||
    code === "CAN_NOT_GET_PROXY_SERVER"
  ) {
    return "Network connection to the video server was interrupted. Check your internet connection and retry.";
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return "Unable to connect to the video consultation room. Please try again.";
}

function formatDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export default function VideoConsultationRoom({
  appointmentId,
  appointmentType,
  scheduledDate,
  scheduledTime,
  currentUserName,
  currentUserRole,
  otherParticipantName,
  otherParticipantRole,
  doctorSpecialization,
  dashboardHref,
}: ConsultationRoomProps) {
  const [phase, setPhase] = useState<RoomPhase>("initializing");
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("DISCONNECTED");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [mediaWarnings, setMediaWarnings] = useState<string[]>([]);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);

  const [micEnabled, setMicEnabled] = useState(true);
  const [camEnabled, setCamEnabled] = useState(true);
  const [speakerEnabled, setSpeakerEnabled] = useState(true);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [hasAudioTrack, setHasAudioTrack] = useState(false);
  const [hasVideoTrack, setHasVideoTrack] = useState(false);
  const [localSpeaking, setLocalSpeaking] = useState(false);
  const [localAudioLevel, setLocalAudioLevel] = useState(0);
  const [remoteSpeaking, setRemoteSpeaking] = useState(false);
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState("");
  const [hardwareMutedNotice, setHardwareMutedNotice] = useState<string | null>(
    null
  );

  const [remoteConnected, setRemoteConnected] = useState(false);
  const [remoteHasVideo, setRemoteHasVideo] = useState(false);
  const [remoteHasAudio, setRemoteHasAudio] = useState(false);
  const [remoteLeftNotice, setRemoteLeftNotice] = useState<string | null>(null);

  const [callSeconds, setCallSeconds] = useState(0);
  const [sessionAttempt, setSessionAttempt] = useState(0);

  const localVideoRef = useRef<HTMLDivElement | null>(null);
  const remoteVideoRef = useRef<HTMLDivElement | null>(null);

  const clientRef = useRef<IAgoraRTCClient | null>(null);
  const localAudioRef = useRef<IMicrophoneAudioTrack | null>(null);
  const localVideoTrackRef = useRef<ICameraVideoTrack | null>(null);
  const remoteUserRef = useRef<IAgoraRTCRemoteUser | null>(null);
  const speakerEnabledRef = useRef(true);
  const sessionSeqRef = useRef(0);
  const cleanupPromiseRef = useRef<Promise<void>>(Promise.resolve());

  const fetchToken = useCallback(async (): Promise<TokenResponse> => {
    const res = await fetch("/api/agora/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appointmentId }),
    });

    const data = await res.json().catch(() => null);

    if (!res.ok) {
      if (typeof data?.error === "string" && data.error.trim()) {
        throw new Error(data.error);
      }
      if (res.status === 401) {
        throw new Error(
          "Your session has expired. Please sign in again to join this video consultation."
        );
      }
      if (res.status === 404) {
        throw new Error("Appointment not found.");
      }
      if (res.status === 403) {
        throw new Error("You are not authorized to join this consultation.");
      }
      throw new Error(
        "Video service is currently unavailable. Please try again."
      );
    }

    if (!data || typeof data !== "object") {
      throw new Error("Video session response was malformed.");
    }

    const appId = typeof data.appId === "string" ? data.appId.trim() : "";
    const channelName =
      typeof data.channelName === "string" ? data.channelName.trim() : "";
    const token = typeof data.token === "string" ? data.token.trim() : "";
    const uid = data.uid;

    if (!/^[0-9a-fA-F]{32}$/.test(appId)) {
      throw new Error(
        "Video service App ID is missing or invalid. Please check the server Agora configuration."
      );
    }
    if (!channelName) {
      throw new Error("Video consultation channel name is missing.");
    }
    if (!token) {
      throw new Error(
        "Video session token could not be generated. Please check the server Agora App ID and App Certificate."
      );
    }
    if (typeof uid !== "number" || !Number.isInteger(uid) || uid <= 0) {
      throw new Error("Video participant UID is invalid.");
    }

    return {
      appId,
      channelName,
      uid,
      token,
      expiresIn: typeof data.expiresIn === "number" ? data.expiresIn : 3600,
    };
  }, [appointmentId]);

  const releaseResources = useCallback(async () => {
    const audioTrack = localAudioRef.current;
    localAudioRef.current = null;
    if (audioTrack) {
      try {
        const mediaTrack = audioTrack.getMediaStreamTrack();
        mediaTrack.onmute = null;
        mediaTrack.onunmute = null;
        audioTrack.stop();
        audioTrack.close();
      } catch {}
    }

    const videoTrack = localVideoTrackRef.current;
    localVideoTrackRef.current = null;
    if (videoTrack) {
      try {
        videoTrack.stop();
        videoTrack.close();
      } catch {}
    }

    const remoteUser = remoteUserRef.current;
    remoteUserRef.current = null;
    if (remoteUser) {
      try {
        remoteUser.videoTrack?.stop();
        remoteUser.audioTrack?.stop();
      } catch {}
    }

    const client = clientRef.current;
    clientRef.current = null;
    if (client) {
      try {
        client.removeAllListeners();
        if (client.connectionState !== "DISCONNECTED") {
          await client.leave();
        }
      } catch {}
    }

    setHasAudioTrack(false);
    setHasVideoTrack(false);
    setRemoteConnected(false);
    setRemoteHasVideo(false);
    setRemoteHasAudio(false);
    setAudioBlocked(false);
    setLocalSpeaking(false);
    setLocalAudioLevel(0);
    setRemoteSpeaking(false);
    setMicrophones([]);
    setSelectedMicId("");
    setHardwareMutedNotice(null);
    setConnectionState("DISCONNECTED");
  }, []);

  // Poll audio volume levels while connected to indicate active speech
  useEffect(() => {
    if (phase !== "connected") {
      setLocalSpeaking(false);
      setLocalAudioLevel(0);
      setRemoteSpeaking(false);
      return;
    }
    const timer = setInterval(() => {
      const localLevel =
        micEnabled && localAudioRef.current
          ? localAudioRef.current.getVolumeLevel()
          : 0;
      const remoteLevel =
        remoteHasAudio && remoteUserRef.current?.audioTrack
          ? remoteUserRef.current.audioTrack.getVolumeLevel()
          : 0;
      setLocalAudioLevel(localLevel);
      setLocalSpeaking(localLevel > 0.04);
      setRemoteSpeaking(remoteLevel > 0.04);
    }, 250);
    return () => clearInterval(timer);
  }, [phase, micEnabled, remoteHasAudio]);

  // Ensure remote audio plays when remoteHasAudio becomes true and speaker is enabled
  useEffect(() => {
    const audioTrack = remoteUserRef.current?.audioTrack;
    if (audioTrack && remoteHasAudio) {
      try {
        audioTrack.setVolume(speakerEnabled ? 100 : 0);
        if (speakerEnabled && !audioTrack.isPlaying) {
          audioTrack.play();
        }
      } catch {
        setAudioBlocked(true);
      }
    }
  }, [remoteHasAudio, remoteConnected, speakerEnabled, phase]);

  // Ensure local video plays whenever track & container are mounted
  useEffect(() => {
    const track = localVideoTrackRef.current;
    const el = localVideoRef.current;
    if (track && el && hasVideoTrack && camEnabled) {
      try {
        track.play(el);
      } catch {}
    }
  }, [hasVideoTrack, camEnabled, phase]);

  // Ensure remote video plays whenever remote video track & container are mounted
  useEffect(() => {
    const remoteUser = remoteUserRef.current;
    const el = remoteVideoRef.current;
    if (remoteUser?.videoTrack && el && remoteHasVideo) {
      try {
        remoteUser.videoTrack.play(el);
      } catch {}
    }
  }, [remoteHasVideo, remoteConnected, phase]);

  // Call duration timer while connected
  useEffect(() => {
    if (phase !== "connected") return;
    const timer = setInterval(() => {
      setCallSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [phase]);

  // Main Agora join lifecycle
  useEffect(() => {
    let cancelled = false;
    const seq = ++sessionSeqRef.current;

    async function connectToRoom() {
      await cleanupPromiseRef.current;
      if (cancelled || seq !== sessionSeqRef.current) return;

      setPhase("initializing");
      setErrorMessage(null);
      setMediaWarnings([]);
      setNoticeMessage(null);
      setRemoteLeftNotice(null);
      setCallSeconds(0);
      setMicEnabled(true);
      setCamEnabled(true);

      try {
        // 1. Obtain authoritative token from backend BEFORE touching Agora channel
        const credentials = await fetchToken();
        if (cancelled || seq !== sessionSeqRef.current) return;

        setPhase("connecting");

        // 2. Dynamically load Agora Web SDK on the client only
        const AgoraRTC = (await import("agora-rtc-sdk-ng")).default;
        AgoraRTC.setLogLevel(3);
        AgoraRTC.onAutoplayFailed = () => {
          if (!cancelled && seq === sessionSeqRef.current) {
            setAudioBlocked(true);
          }
        };

        if (cancelled || seq !== sessionSeqRef.current) return;

        const client = AgoraRTC.createClient({ mode: "rtc", codec: "vp8" });
        clientRef.current = client;

        const subscribeAndPlay = async (
          user: IAgoraRTCRemoteUser,
          mediaType: "audio" | "video"
        ) => {
          if (cancelled || seq !== sessionSeqRef.current) return;
          try {
            await client.subscribe(user, mediaType);
            if (cancelled || seq !== sessionSeqRef.current) return;

            remoteUserRef.current = user;
            setRemoteConnected(true);
            setRemoteLeftNotice(null);

            if (mediaType === "video") {
              setRemoteHasVideo(true);
              if (remoteVideoRef.current) {
                user.videoTrack?.play(remoteVideoRef.current);
              }
            }
            if (mediaType === "audio") {
              setRemoteHasAudio(true);
              if (user.audioTrack) {
                user.audioTrack.setVolume(speakerEnabledRef.current ? 100 : 0);
                try {
                  user.audioTrack.play();
                } catch {
                  setAudioBlocked(true);
                }
              }
            }
          } catch {
            setNoticeMessage(
              "Having trouble receiving participant media. Retrying..."
            );
          }
        };

        client.on(
          "connection-state-change",
          (
            curState: ConnectionState,
            _revState: ConnectionState,
            reason?: ConnectionDisconnectedReason
          ) => {
            if (cancelled || seq !== sessionSeqRef.current) return;
            setConnectionState(curState);

            if (curState === "CONNECTED") {
              setPhase("connected");
              setNoticeMessage(null);
            } else if (curState === "RECONNECTING") {
              setPhase("reconnecting");
              setNoticeMessage(
                "Network interruption detected. Attempting to reconnect..."
              );
            } else if (curState === "DISCONNECTED" && reason) {
              if (reason === "TOKEN_EXPIRE") {
                setErrorMessage(
                  "Your consultation session token expired. Please rejoin the call."
                );
                setPhase("error");
              } else if (reason === "UID_CONFLICT") {
                setErrorMessage(
                  "Another session joined with your account. Please close duplicate tabs and rejoin."
                );
                setPhase("error");
              } else if (reason !== "LEAVE") {
                setErrorMessage(
                  "Connection to the consultation server was lost. Please retry."
                );
                setPhase("error");
              }
            }
          }
        );

        client.on("user-joined", () => {
          if (cancelled || seq !== sessionSeqRef.current) return;
          setRemoteConnected(true);
          setRemoteLeftNotice(null);
        });

        client.on("user-left", (user, reason) => {
          if (cancelled || seq !== sessionSeqRef.current) return;
          if (remoteUserRef.current && remoteUserRef.current.uid !== user.uid) {
            return;
          }
          remoteUserRef.current = null;
          setRemoteConnected(false);
          setRemoteHasVideo(false);
          setRemoteHasAudio(false);
          setRemoteSpeaking(false);
          setRemoteLeftNotice(
            reason === "Quit"
              ? `${otherParticipantName} has left the consultation.`
              : `${otherParticipantName} was disconnected. Waiting for them to rejoin...`
          );
        });

        client.on("user-published", async (user, mediaType) => {
          if (mediaType === "audio" || mediaType === "video") {
            await subscribeAndPlay(user, mediaType);
          }
        });

        client.on("user-unpublished", (user, mediaType) => {
          if (cancelled || seq !== sessionSeqRef.current) return;
          if (remoteUserRef.current && remoteUserRef.current.uid !== user.uid) {
            return;
          }
          if (mediaType === "video") {
            setRemoteHasVideo(false);
          }
          if (mediaType === "audio") {
            setRemoteHasAudio(false);
            setRemoteSpeaking(false);
          }
        });

        client.on("token-privilege-will-expire", async () => {
          if (cancelled || seq !== sessionSeqRef.current) return;
          try {
            const refreshed = await fetchToken();
            await client.renewToken(refreshed.token);
          } catch {
            setNoticeMessage(
              "Session token is expiring soon and could not be refreshed automatically."
            );
          }
        });

        client.on("token-privilege-did-expire", async () => {
          if (cancelled || seq !== sessionSeqRef.current) return;
          setErrorMessage(
            "Your 1-hour session token has expired. Please rejoin the consultation."
          );
          setPhase("error");
          await releaseResources();
        });

        // 3. Join the Agora channel with the server-issued token & UID
        await client.join(
          credentials.appId,
          credentials.channelName,
          credentials.token,
          credentials.uid
        );

        if (cancelled || seq !== sessionSeqRef.current) {
          await releaseResources();
          return;
        }

        // Subscribe to any remote participants who already published before/during join
        for (const existingUser of client.remoteUsers) {
          if (existingUser.hasVideo && !existingUser.videoTrack) {
            await subscribeAndPlay(existingUser, "video");
          }
          if (existingUser.hasAudio && !existingUser.audioTrack) {
            await subscribeAndPlay(existingUser, "audio");
          }
        }

        // 4. Acquire microphone & camera independently so one denial doesn't crash the whole call
        const [audioResult, videoResult] = await Promise.allSettled([
          AgoraRTC.createMicrophoneAudioTrack({
            AEC: true,
            ANS: true,
            AGC: true,
          }),
          AgoraRTC.createCameraVideoTrack(),
        ]);

        if (cancelled || seq !== sessionSeqRef.current) {
          if (audioResult.status === "fulfilled") {
            audioResult.value.stop();
            audioResult.value.close();
          }
          if (videoResult.status === "fulfilled") {
            videoResult.value.stop();
            videoResult.value.close();
          }
          await releaseResources();
          return;
        }

        const warnings: string[] = [];
        const tracksToPublish: Array<IMicrophoneAudioTrack | ICameraVideoTrack> =
          [];

        if (audioResult.status === "fulfilled") {
          localAudioRef.current = audioResult.value;
          setHasAudioTrack(true);
          setMicEnabled(true);
          tracksToPublish.push(audioResult.value);

          try {
            const mediaTrack = audioResult.value.getMediaStreamTrack();
            const activeDeviceId = mediaTrack.getSettings?.().deviceId || "";
            if (mediaTrack.muted) {
              setHardwareMutedNotice(
                "Your microphone input is muted by your device or OS. Check your hardware mute key or switch microphone input below."
              );
            }
            mediaTrack.onmute = () => {
              if (!cancelled && seq === sessionSeqRef.current) {
                setHardwareMutedNotice(
                  "Your microphone input is muted by your device or OS. Check your hardware mute key or switch microphone input below."
                );
              }
            };
            mediaTrack.onunmute = () => {
              if (!cancelled && seq === sessionSeqRef.current) {
                setHardwareMutedNotice(null);
              }
            };

            const mics = await AgoraRTC.getMicrophones(true);
            if (!cancelled && seq === sessionSeqRef.current && mics.length > 0) {
              setMicrophones(mics);
              setSelectedMicId(activeDeviceId || mics[0].deviceId);
            }
          } catch {}
        } else {
          setHasAudioTrack(false);
          setMicEnabled(false);
          warnings.push(classifyMediaError("microphone", audioResult.reason));
        }

        if (videoResult.status === "fulfilled") {
          localVideoTrackRef.current = videoResult.value;
          setHasVideoTrack(true);
          setCamEnabled(true);
          tracksToPublish.push(videoResult.value);
          if (localVideoRef.current) {
            videoResult.value.play(localVideoRef.current);
          }
        } else {
          setHasVideoTrack(false);
          setCamEnabled(false);
          warnings.push(classifyMediaError("camera", videoResult.reason));
        }

        setMediaWarnings(warnings);

        if (tracksToPublish.length > 0) {
          await client.publish(tracksToPublish);
        }

        if (cancelled || seq !== sessionSeqRef.current) {
          await releaseResources();
          return;
        }

        setConnectionState(client.connectionState);
        setPhase("connected");
      } catch (err) {
        if (cancelled || seq !== sessionSeqRef.current) return;
        await releaseResources();
        setErrorMessage(classifyAgoraError(err));
        setPhase("error");
      }
    }

    connectToRoom();

    return () => {
      cancelled = true;
      sessionSeqRef.current += 1;
      cleanupPromiseRef.current = releaseResources();
    };
  }, [fetchToken, otherParticipantName, releaseResources, sessionAttempt]);

  const toggleMicrophone = async () => {
    const track = localAudioRef.current;
    if (!track) return;
    const next = !micEnabled;
    try {
      await track.setEnabled(next);
      setMicEnabled(next);
    } catch {
      setNoticeMessage("Could not update microphone state.");
    }
  };

  const handleMicrophoneChange = async (deviceId: string) => {
    const track = localAudioRef.current;
    setSelectedMicId(deviceId);
    if (!track || !deviceId) return;
    try {
      await track.setDevice(deviceId);
      setHardwareMutedNotice(null);
      setNoticeMessage("Microphone input switched.");
    } catch {
      setNoticeMessage("Unable to switch microphone device.");
    }
  };

  const toggleCamera = async () => {
    const track = localVideoTrackRef.current;
    if (!track) return;
    const next = !camEnabled;
    try {
      await track.setEnabled(next);
      setCamEnabled(next);
    } catch {
      setNoticeMessage("Could not update camera state.");
    }
  };

  const toggleSpeaker = () => {
    const next = !speakerEnabled;
    speakerEnabledRef.current = next;
    setSpeakerEnabled(next);
    const audioTrack = remoteUserRef.current?.audioTrack;
    if (audioTrack) {
      try {
        audioTrack.setVolume(next ? 100 : 0);
        if (next) {
          audioTrack.play();
          setAudioBlocked(false);
        }
      } catch {
        if (next) setAudioBlocked(true);
      }
    } else if (next) {
      setAudioBlocked(false);
    }
  };

  const enableBlockedAudio = () => {
    speakerEnabledRef.current = true;
    setSpeakerEnabled(true);
    setAudioBlocked(false);
    const audioTrack = remoteUserRef.current?.audioTrack;
    if (audioTrack) {
      try {
        audioTrack.setVolume(100);
        audioTrack.play();
      } catch {
        setNoticeMessage(
          "Please check your browser or system speaker settings and click Enable Audio again."
        );
      }
    }
  };

  const handleEndCall = async () => {
    sessionSeqRef.current += 1;
    cleanupPromiseRef.current = releaseResources();
    await cleanupPromiseRef.current;
    setPhase("ended");
  };

  const handleRejoin = () => {
    setSessionAttempt((prev) => prev + 1);
  };

  const statusBadge = (() => {
    if (phase === "initializing" || phase === "connecting") {
      return {
        label: phase === "initializing" ? "Authorizing..." : "Connecting...",
        dot: "bg-amber-400 animate-pulse",
        pill: "border-amber-500/30 bg-amber-500/10 text-amber-300",
      };
    }
    if (phase === "reconnecting" || connectionState === "RECONNECTING") {
      return {
        label: "Reconnecting...",
        dot: "bg-amber-400 animate-ping",
        pill: "border-amber-500/30 bg-amber-500/10 text-amber-300",
      };
    }
    if (phase === "connected" && connectionState === "CONNECTED") {
      return {
        label: "Connected",
        dot: "bg-[#24D6A0] animate-pulse",
        pill: "border-[#24D6A0]/30 bg-[#24D6A0]/10 text-[#24D6A0]",
      };
    }
    if (phase === "ended") {
      return {
        label: "Call Ended",
        dot: "bg-slate-400",
        pill: "border-white/15 bg-white/5 text-[#A2AEC3]",
      };
    }
    return {
      label: "Disconnected",
      dot: "bg-rose-400",
      pill: "border-rose-500/30 bg-rose-500/10 text-rose-300",
    };
  })();

  return (
    <div className="relative overflow-hidden">
      <div className="hero-glow hero-glow-cyan" />
      <div className="hero-glow hero-glow-purple" />
      <div className="hero-grid" />

      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        {/* Top Consultation Header */}
        <div className="rounded-3xl border border-white/10 bg-gradient-to-r from-[#0F1B3B] via-[#121E42] to-[#1C1645] p-5 shadow-2xl sm:p-6">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="inline-flex items-center gap-2 rounded-full border border-[#16C9E8]/30 bg-[#16C9E8]/10 px-3 py-1 text-[11px] font-bold tracking-wider text-[#65DFF0] uppercase">
                  <svg
                    className="h-3.5 w-3.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    aria-hidden="true"
                  >
                    <rect x="2" y="6" width="14" height="12" rx="2" />
                    <path d="m16 10 6-3v10l-6-3z" />
                  </svg>
                  {appointmentType}
                </span>

                <span
                  className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[11px] font-bold ${statusBadge.pill}`}
                >
                  <span className={`h-2 w-2 rounded-full ${statusBadge.dot}`} />
                  {statusBadge.label}
                </span>

                {phase === "connected" && (
                  <span className="rounded-full border border-white/10 bg-white/5 px-3 py-1 font-mono text-xs font-semibold text-[#CBD5E5]">
                    {formatDuration(callSeconds)}
                  </span>
                )}
              </div>

              <h1 className="text-xl font-extrabold text-white sm:text-2xl">
                Consultation with {otherParticipantName}
              </h1>
              <p className="text-xs text-[#A2AEC3] sm:text-sm">
                <span className="font-semibold text-[#65DFF0]">
                  {otherParticipantRole}
                </span>
                {otherParticipantRole === "Doctor" && doctorSpecialization
                  ? ` · ${doctorSpecialization}`
                  : ""}{" "}
                · Scheduled {scheduledDate} at {scheduledTime}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="rounded-2xl border border-white/10 bg-[#080D23]/60 px-4 py-2.5 text-xs">
                <span className="block text-[10px] font-bold uppercase tracking-wider text-[#8794AD]">
                  Signed In As ({currentUserRole})
                </span>
                <span className="font-semibold text-white">
                  {currentUserName}
                </span>
              </div>

              <Link
                href={dashboardHref}
                onClick={() => {
                  void releaseResources();
                }}
                className="rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-xs font-bold text-[#CBD5E5] transition hover:border-white/25 hover:bg-white/10 hover:text-white"
              >
                ← Back to Dashboard
              </Link>
            </div>
          </div>
        </div>

        {/* Media Permission Warnings (non-fatal) */}
        {mediaWarnings.length > 0 && phase !== "error" && phase !== "ended" && (
          <div
            role="status"
            className="mt-4 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <p className="font-bold text-amber-300">
                  Device Permission / Hardware Notice
                </p>
                {mediaWarnings.map((warning) => (
                  <p key={warning}>{warning}</p>
                ))}
              </div>
              <button
                type="button"
                onClick={handleRejoin}
                className="shrink-0 rounded-xl border border-amber-400/40 bg-amber-500/20 px-3.5 py-2 font-bold text-amber-200 transition hover:bg-amber-500/30"
              >
                Retry Devices
              </button>
            </div>
          </div>
        )}

        {/* Autoplay Blocked Banner (requires user click to unlock browser audio) */}
        {audioBlocked && phase !== "error" && phase !== "ended" && (
          <div
            role="alert"
            className="mt-4 rounded-2xl border border-amber-400/50 bg-amber-500/15 p-4 text-xs text-amber-100 shadow-lg"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="font-bold text-amber-300">
                  Browser Audio Playback Blocked
                </p>
                <p className="mt-0.5 text-amber-100/90">
                  Your browser paused incoming audio until you interact with the
                  page. Click Enable Audio to hear {otherParticipantName}.
                </p>
              </div>
              <button
                type="button"
                onClick={enableBlockedAudio}
                className="shrink-0 rounded-xl bg-gradient-to-r from-[#16C9E8] to-[#398BF2] px-4 py-2 font-bold text-white shadow transition hover:opacity-95"
              >
                Enable Audio
              </button>
            </div>
          </div>
        )}

        {/* Hardware / OS Microphone Muted Notice */}
        {hardwareMutedNotice && phase !== "error" && phase !== "ended" && (
          <div
            role="alert"
            className="mt-4 rounded-2xl border border-rose-400/40 bg-rose-500/15 px-4 py-3 text-xs font-medium text-rose-200"
          >
            {hardwareMutedNotice}
          </div>
        )}

        {/* Transient Network / Remote Participant Notice */}
        {(noticeMessage || remoteLeftNotice) &&
          phase !== "error" &&
          phase !== "ended" && (
            <div
              role="status"
              className="mt-4 rounded-2xl border border-cyan-500/30 bg-cyan-500/10 px-4 py-3 text-xs font-medium text-cyan-200"
            >
              {noticeMessage || remoteLeftNotice}
            </div>
          )}

        {/* Error State */}
        {phase === "error" && (
          <div className="mt-6 rounded-3xl border border-rose-500/30 bg-[#0E1733] p-8 text-center shadow-2xl">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-rose-500/30 bg-rose-500/10 text-2xl text-rose-300">
              !
            </div>
            <h2 className="mt-4 text-xl font-extrabold text-white">
              Unable to Connect Video Consultation
            </h2>
            <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-[#A2AEC3]">
              {errorMessage ||
                "An unexpected error occurred while connecting to the consultation room."}
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={handleRejoin}
                className="rounded-xl bg-gradient-to-r from-[#16C9E8] via-[#398BF2] to-[#9560F5] px-6 py-2.5 text-sm font-bold text-white shadow-[0_8px_28px_rgba(57,139,242,.25)] transition hover:opacity-95"
              >
                Try Again
              </button>
              <Link
                href={dashboardHref}
                className="rounded-xl border border-white/15 bg-white/5 px-6 py-2.5 text-sm font-bold text-[#CBD5E5] transition hover:bg-white/10 hover:text-white"
              >
                Return to Dashboard
              </Link>
            </div>
          </div>
        )}

        {/* Call Ended State */}
        {phase === "ended" && (
          <div className="mt-6 rounded-3xl border border-white/10 bg-[#0E1733] p-8 text-center shadow-2xl">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-[#24D6A0]/30 bg-[#24D6A0]/10 text-2xl text-[#24D6A0]">
              ✓
            </div>
            <h2 className="mt-4 text-xl font-extrabold text-white">
              Video Consultation Ended
            </h2>
            <p className="mx-auto mt-2 max-w-md text-sm text-[#A2AEC3]">
              You have disconnected from the consultation room and your camera
              and microphone have been turned off.
              {callSeconds > 0 && (
                <span className="mt-1 block font-mono text-xs text-[#65DFF0]">
                  Session duration: {formatDuration(callSeconds)}
                </span>
              )}
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={handleRejoin}
                className="rounded-xl bg-gradient-to-r from-[#16C9E8] via-[#398BF2] to-[#9560F5] px-6 py-2.5 text-sm font-bold text-white shadow-[0_8px_28px_rgba(57,139,242,.25)] transition hover:opacity-95"
              >
                Rejoin Consultation
              </button>
              <Link
                href={dashboardHref}
                className="rounded-xl border border-white/15 bg-white/5 px-6 py-2.5 text-sm font-bold text-[#CBD5E5] transition hover:bg-white/10 hover:text-white"
              >
                Back to Dashboard
              </Link>
            </div>
          </div>
        )}

        {/* Main Video Stage + Controls */}
        {phase !== "error" && phase !== "ended" && (
          <div className="mt-6 space-y-5">
            <div className="booking-frame rounded-3xl p-[1px]">
              <div className="relative overflow-hidden rounded-[23px] bg-[#0B142A]">
                {/* Remote Participant Stage */}
                <div className="relative aspect-[4/3] w-full sm:aspect-video lg:h-[540px] lg:aspect-auto">
                  <div
                    ref={remoteVideoRef}
                    className={`absolute inset-0 h-full w-full transition-opacity ${
                      remoteHasVideo ? "opacity-100" : "pointer-events-none opacity-0"
                    }`}
                  />

                  {/* Remote Placeholder / Waiting / Camera Off */}
                  {!remoteHasVideo && (
                    <div className="relative z-10 flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#0B142A] via-[#0E1733] to-[#161238] px-6 text-center">
                      <div className="flex h-20 w-20 items-center justify-center rounded-full border border-[#16C9E8]/30 bg-gradient-to-br from-[#16C9E8]/20 to-[#9560F5]/20 text-2xl font-extrabold text-[#65DFF0] shadow-lg">
                        {otherParticipantName.slice(0, 2).toUpperCase()}
                      </div>

                      {phase === "initializing" || phase === "connecting" ? (
                        <>
                          <p className="mt-4 text-base font-bold text-white">
                            Preparing secure consultation room...
                          </p>
                          <p className="mt-1 text-xs text-[#8794AD]">
                            Verifying appointment access and connecting to
                            Agora RTC
                          </p>
                        </>
                      ) : remoteConnected ? (
                        <>
                          <p className="mt-4 text-base font-bold text-white">
                            {otherParticipantName}
                          </p>
                          <p className="mt-1 text-xs text-[#A2AEC3]">
                            Camera is currently turned off
                          </p>
                        </>
                      ) : (
                        <>
                          <p className="mt-4 text-base font-bold text-white">
                            Waiting for {otherParticipantName} to join...
                          </p>
                          <p className="mt-1 max-w-md text-xs text-[#8794AD]">
                            {otherParticipantRole === "Doctor"
                              ? "Your doctor will appear here as soon as they enter the consultation room."
                              : "The patient will appear here as soon as they join the consultation room."}
                          </p>
                        </>
                      )}
                    </div>
                  )}

                  {/* Remote Participant Top-Left Overlay */}
                  <div className="pointer-events-none absolute left-4 top-4 z-20 flex items-center gap-2 rounded-full border border-white/15 bg-[#080D23]/80 px-3.5 py-1.5 text-xs backdrop-blur-md">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        remoteConnected ? "bg-[#24D6A0]" : "bg-amber-400"
                      }`}
                    />
                    <span className="font-bold text-white">
                      {otherParticipantName}
                    </span>
                    <span className="text-[10px] font-semibold uppercase text-[#8794AD]">
                      {otherParticipantRole}
                    </span>
                    {remoteConnected && !remoteHasAudio && (
                      <span className="rounded-full bg-rose-500/20 px-2 py-0.5 text-[10px] font-bold text-rose-300">
                        Muted
                      </span>
                    )}
                    {remoteConnected && remoteHasAudio && remoteSpeaking && (
                      <span className="rounded-full bg-[#24D6A0]/20 px-2 py-0.5 text-[10px] font-bold text-[#24D6A0]">
                        Speaking
                      </span>
                    )}
                  </div>

                  {/* Local Self-View Preview (Responsive PiP across Mobile, Tablet, Laptop, Desktop) */}
                  <div className="absolute bottom-3 right-3 z-20 w-32 overflow-hidden rounded-xl border border-white/20 bg-[#080D23] shadow-2xl sm:bottom-4 sm:right-4 sm:w-52 sm:rounded-2xl md:w-64">
                    <div className="relative aspect-video w-full">
                      <div
                        ref={localVideoRef}
                        className={`absolute inset-0 h-full w-full transition-opacity ${
                          hasVideoTrack && camEnabled
                            ? "opacity-100"
                            : "pointer-events-none opacity-0"
                        }`}
                      />
                      {(!hasVideoTrack || !camEnabled) && (
                        <div className="relative z-10 flex h-full w-full flex-col items-center justify-center bg-[#0E1733] px-2 text-center">
                          <div className="flex h-7 w-7 items-center justify-center rounded-full bg-white/10 text-[10px] font-bold text-[#65DFF0] sm:h-10 sm:w-10 sm:text-xs">
                            {currentUserName.slice(0, 2).toUpperCase()}
                          </div>
                          <span className="mt-1 text-[10px] font-semibold text-[#A2AEC3] sm:mt-1.5 sm:text-[11px]">
                            {hasVideoTrack ? "Camera Off" : "No Camera"}
                          </span>
                        </div>
                      )}
                      <div className="pointer-events-none absolute inset-x-1.5 bottom-1.5 flex items-center justify-between rounded-md bg-[#080D23]/80 px-2 py-0.5 text-[10px] backdrop-blur-sm sm:inset-x-2 sm:bottom-2 sm:rounded-lg sm:px-2.5 sm:py-1 sm:text-[11px]">
                        <span className="truncate font-semibold text-white">
                          You ({currentUserRole})
                        </span>
                        {!micEnabled || !hasAudioTrack ? (
                          <span className="ml-1 shrink-0 font-bold text-rose-300">
                            Muted
                          </span>
                        ) : localSpeaking ? (
                          <span className="ml-1 shrink-0 font-bold text-[#24D6A0]">
                            Mic Active
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Bottom Call Control Bar */}
            <div className="rounded-2xl border border-white/10 bg-[#0E1733] px-4 py-4 shadow-lg sm:px-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="hidden md:flex items-center gap-3 text-xs text-[#8794AD]">
                  <span className="inline-flex h-2 w-2 rounded-full bg-[#24D6A0]" />
                  <span>
                    Encrypted Agora RTC session · Only assigned doctor and
                    patient can join
                  </span>
                </div>

                <div className="flex flex-1 flex-wrap items-center justify-center gap-3 md:flex-initial">
                  {/* Microphone Toggle */}
                  <button
                    type="button"
                    onClick={toggleMicrophone}
                    disabled={!hasAudioTrack || phase === "initializing"}
                    aria-pressed={!micEnabled}
                    className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm ${
                      micEnabled && hasAudioTrack
                        ? "border-white/15 bg-white/5 text-white hover:bg-white/10"
                        : "border-rose-500/40 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25"
                    }`}
                  >
                    {micEnabled && hasAudioTrack ? (
                      <svg
                        className="h-4 w-4"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2}
                        aria-hidden="true"
                      >
                        <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                        <path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3" />
                      </svg>
                    ) : (
                      <svg
                        className="h-4 w-4"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2}
                        aria-hidden="true"
                      >
                        <path d="m2 2 20 20M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V5a3 3 0 0 0-5.94-.6" />
                        <path d="M17 16.95A7 7 0 0 1 5 12v-2M19 10v2a7 7 0 0 1-.11 1.23M12 19v3" />
                      </svg>
                    )}
                    <span>
                      {micEnabled && hasAudioTrack ? "Mic On" : "Mic Off"}
                    </span>
                    {micEnabled && hasAudioTrack && (
                      <span
                        aria-hidden="true"
                        className="ml-1 inline-flex h-2 w-8 overflow-hidden rounded-full bg-white/10"
                      >
                        <span
                          className="h-full bg-[#24D6A0] transition-all duration-150"
                          style={{
                            width: `${Math.min(100, Math.round(localAudioLevel * 220))}%`,
                          }}
                        />
                      </span>
                    )}
                  </button>

                  {/* Microphone Device Selector */}
                  {microphones.length > 0 && hasAudioTrack && (
                    <label className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs text-[#CBD5E5]">
                      <span className="sr-only">Select microphone</span>
                      <select
                        aria-label="Select microphone"
                        value={selectedMicId}
                        onChange={(e) => {
                          void handleMicrophoneChange(e.target.value);
                        }}
                        className="max-w-[150px] truncate bg-transparent text-xs font-semibold text-white outline-none sm:max-w-[190px]"
                      >
                        {microphones.map((mic, index) => (
                          <option
                            key={mic.deviceId || index}
                            value={mic.deviceId}
                            className="bg-[#0E1733] text-white"
                          >
                            {mic.label || `Microphone ${index + 1}`}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  {/* Camera Toggle */}
                  <button
                    type="button"
                    onClick={toggleCamera}
                    disabled={!hasVideoTrack || phase === "initializing"}
                    aria-pressed={!camEnabled}
                    className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm ${
                      camEnabled && hasVideoTrack
                        ? "border-white/15 bg-white/5 text-white hover:bg-white/10"
                        : "border-rose-500/40 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25"
                    }`}
                  >
                    {camEnabled && hasVideoTrack ? (
                      <svg
                        className="h-4 w-4"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2}
                        aria-hidden="true"
                      >
                        <rect x="2" y="6" width="14" height="12" rx="2" />
                        <path d="m16 10 6-3v10l-6-3z" />
                      </svg>
                    ) : (
                      <svg
                        className="h-4 w-4"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2}
                        aria-hidden="true"
                      >
                        <path d="m2 2 20 20M10.66 6H14a2 2 0 0 1 2 2v3.34l1 1L22 8v8" />
                        <path d="M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2" />
                      </svg>
                    )}
                    <span>
                      {camEnabled && hasVideoTrack ? "Camera On" : "Camera Off"}
                    </span>
                  </button>

                  {/* Speaker On/Off (also unlocks browser audio autoplay on click) */}
                  <button
                    type="button"
                    onClick={toggleSpeaker}
                    disabled={phase === "initializing"}
                    aria-pressed={!speakerEnabled}
                    className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm ${
                      speakerEnabled && !audioBlocked
                        ? "border-white/15 bg-white/5 text-white hover:bg-white/10"
                        : "border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                    }`}
                  >
                    {speakerEnabled && !audioBlocked ? (
                      <svg
                        className="h-4 w-4"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2}
                        aria-hidden="true"
                      >
                        <path d="M11 5 6 9H2v6h4l5 4V5Z" />
                        <path d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14" />
                      </svg>
                    ) : (
                      <svg
                        className="h-4 w-4"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2}
                        aria-hidden="true"
                      >
                        <path d="M11 5 6 9H2v6h4l5 4V5Z" />
                        <path d="m22 9-6 6M16 9l6 6" />
                      </svg>
                    )}
                    <span>
                      {audioBlocked
                        ? "Enable Audio"
                        : speakerEnabled
                          ? "Speaker On"
                          : "Speaker Off"}
                    </span>
                  </button>

                  {/* End Call */}
                  <button
                    type="button"
                    onClick={handleEndCall}
                    className="inline-flex items-center gap-2 rounded-xl border border-rose-500/50 bg-rose-600 px-5 py-2.5 text-xs font-bold text-white shadow-lg transition hover:bg-rose-500 sm:text-sm"
                  >
                    <svg
                      className="h-4 w-4"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      aria-hidden="true"
                    >
                      <path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 2.59 3.4Z" />
                    </svg>
                    <span>End Call</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
