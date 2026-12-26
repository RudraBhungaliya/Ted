"use client";

import { ReactNode, useState, useEffect, useRef } from "react";
import { useInterviewStore, type AnswerStyle } from "../features/interview/store";
import AnswerStyleToggle from "../features/interview/AnswerStyleToggle";
import AnswerText from "../components/ui/AnswerText";
import AudioCheck from "../features/interview/AudioCheck";
import CoachingBar from "../features/interview/CoachingBar";
import QuestionBadge from "../features/interview/QuestionBadge";
import GoalSelect from "../features/goals/GoalSelect";
import {
  X,
  EyeOff,
  Maximize2,
  Briefcase,
  Coffee,
  Monitor,
  Mic,
  Send,
  History as HistoryIcon,
  Camera,
  Code2,
} from "lucide-react";
import {
  startScreenAnalysisLoop,
  analyzeDesktopScreenNow,
  solveScreenProblem,
  type ScreenCaptureLoop,
} from "../lib/screen/capture";
import type { AudioEngine } from "../lib/realtime/audio";
import { billingApi } from "../lib/api/endpoints";

type Props = {
  children?: ReactNode;
  onStart: (audio: AudioEngine) => void;
  onStop: () => void;
  onSetMode?: (mode: "interview" | "meeting") => void;
  onToggleMicTrigger?: (enabled: boolean) => void;
  onSetAnswerStyle: (style: AnswerStyle) => void;
  onSendPrompt?: (text: string) => void;
};

type SessionPhase = "idle" | "mode-selection" | "audio-check" | "active";

export default function FloatingPanel({
  children,
  onStart,
  onStop,
  onSetMode,
  onToggleMicTrigger,
  onSetAnswerStyle,
  onSendPrompt,
}: Props) {
  const isRecording = useInterviewStore((state) => state.isRecording);
  const isAiResponding = useInterviewStore((state) => state.isAiResponding);
  const isConnected = useInterviewStore((state) => state.isConnected);
  const status = useInterviewStore((state) => state.status);
  const storeError = useInterviewStore((state) => state.error);
  const hasSystemAudio = useInterviewStore((state) => state.hasSystemAudio);
  const micTriggersAi = useInterviewStore((state) => state.micTriggersAi);

  const history = useInterviewStore((state) => state.history);
  const finalTranscript = useInterviewStore((state) => state.finalTranscript);
  const partialTranscript = useInterviewStore(
    (state) => state.partialTranscript,
  );
  const aiResponse = useInterviewStore((state) => state.aiResponse);
  const sessionMode = useInterviewStore((state) => state.sessionMode);
  const screenAssistEnabled = useInterviewStore(
    (state) => state.screenAssistEnabled,
  );
  const screenAnalysis = useInterviewStore((state) => state.screenAnalysis);
  const realtimeSessionId = useInterviewStore(
    (state) => state.realtimeSessionId,
  );

  const [promptInput, setPromptInput] = useState("");
  const [showPastPairs, setShowPastPairs] = useState(false);
  const [snappingScreen, setSnappingScreen] = useState(false);
  const [isReadingProblem, setIsReadingProblem] = useState(false);
  const isReadingProblemRef = useRef(false);

  const transcriptSnapshotRef = useRef("");
  const answerRef = useRef<HTMLDivElement>(null);

  // Cluely-style conversation history memory states
  const [conversationHistory, setConversationHistory] = useState<
    Array<{ question: string; answer: string }>
  >([]);
  const [currentQuestion, setCurrentQuestion] = useState("");

  // Hiding the overlay from screen sharing is a premium feature. The desktop
  // app starts with it on; this only changes it once the plan is known. The
  // overlay loads before the user signs in, so check again on focus and when a
  // session starts.
  useEffect(() => {
    const desktopControls = (window as any).desktopControls;
    if (!desktopControls?.setContentProtection) return;

    const syncContentProtection = async () => {
      try {
        const res = await billingApi.getSubscription();
        const subscription = res?.data;
        const isSubscribed =
          subscription?.status === "ACTIVE" &&
          (!subscription.expiresAt ||
            new Date(subscription.expiresAt).getTime() > Date.now());
        await desktopControls.setContentProtection(isSubscribed);
      } catch {
        // Signed out or offline: keep the current setting.
      }
    };

    void syncContentProtection();
    window.addEventListener("focus", syncContentProtection);
    return () => window.removeEventListener("focus", syncContentProtection);
  }, [isRecording]);

  // Process history to sync conversationHistory and currentQuestion
  useEffect(() => {
    const pairs: Array<{ question: string; answer: string }> = [];
    let currentPair: { question: string; answer: string } | null = null;

    for (const turn of history) {
      if (turn.role === "interviewer") {
        if (currentPair) {
          pairs.push(currentPair);
        }
        currentPair = { question: turn.text, answer: "" };
      } else if (turn.role === "ai" || turn.role === "assistant") {
        if (currentPair) {
          currentPair.answer = turn.text;
          pairs.push(currentPair);
          currentPair = null;
        } else {
          pairs.push({ question: "Follow-up", answer: turn.text });
        }
      }
    }
    if (currentPair) {
      pairs.push(currentPair);
    }

    // Keep the latest pair pinned at top (reversed order)
    const reversed = [...pairs].reverse();
    setConversationHistory(reversed);

    // Get the latest completed interviewer question
    const lastInterviewer = history
      .slice()
      .reverse()
      .find((t) => t.role === "interviewer");
    if (lastInterviewer) {
      setCurrentQuestion(lastInterviewer.text);
    } else {
      setCurrentQuestion("");
    }
  }, [history]);

  // Answer display helper
  const displayAnswer = isReadingProblem
    ? "Reading your screen..."
    : isAiResponding
    ? aiResponse
    : (conversationHistory[0]?.answer || (sessionMode === "meeting" ? "Waiting for discussion..." : "Waiting for question..."));

  // Keep scroll position pinned to the top of the answer container while streaming or on question change
  useEffect(() => {
    if (answerRef.current) {
      if (isAiResponding) {
        answerRef.current.scrollTop = 0;
      }
    }
  }, [displayAnswer, isAiResponding]);

  useEffect(() => {
    if (answerRef.current) {
      answerRef.current.scrollTop = 0;
    }
  }, [currentQuestion]);

  // Track the lifecycle of session configuration local to this panel
  const [phase, setPhase] = useState<SessionPhase>("idle");

  // Target website selection state
  const [targetUrl, setTargetUrl] = useState("https://leetcode.com");
  const [customUrl, setCustomUrl] = useState("");

  // Synchronize phase with external recording state changes
  useEffect(() => {
    if (isRecording) {
      setPhase("active");
    } else if (phase === "active" && !isRecording) {
      setPhase("idle");
    }
  }, [isRecording]);

  useEffect(() => {
    transcriptSnapshotRef.current = [
      ...history.map((turn) => `${turn.role}: ${turn.text}`),
      finalTranscript ? `final: ${finalTranscript}` : "",
      partialTranscript ? `partial: ${partialTranscript}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }, [history, finalTranscript, partialTranscript]);

  const [isStealth, setIsStealth] = useState(false);
  const [savedSize, setSavedSize] = useState({ width: 380, height: 480 });
  const [isIframe, setIsIframe] = useState(false);

  useEffect(() => {
    setIsIframe(typeof window !== "undefined" && window.parent !== window);
  }, []);

  const panelRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isResizing, setIsResizing] = useState(false);

  // The desktop overlay is a large transparent window. It lets clicks through
  // to the apps below, except while the pointer is over something usable.
  const [acceptsMouse, setAcceptsMouse] = useState(false);
  const isMouseHeld = isDragging || isResizing;

  useEffect(() => {
    // A drag can outrun the panel; without the mouse it would never end.
    (window as any).desktopControls?.setClickThrough?.(
      !acceptsMouse && !isMouseHeld,
    );
  }, [acceptsMouse, isMouseHeld]);

  useEffect(() => {
    // Mouse moves arrive even while clicks pass through (`forward: true`).
    const handleMouseMove = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const isOverPanel = Boolean(target && panelRef.current?.contains(target));
      // In compact mode only the controls and code (to scroll) take the mouse.
      setAcceptsMouse(
        isOverPanel &&
          (!isStealth || Boolean(target?.closest("button, input, textarea, pre"))),
      );
    };
    const handleMouseLeave = () => setAcceptsMouse(false);

    window.addEventListener("mousemove", handleMouseMove);
    document.documentElement.addEventListener("mouseleave", handleMouseLeave);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      document.documentElement.removeEventListener(
        "mouseleave",
        handleMouseLeave,
      );
    };
  }, [isStealth]);

  const screenLoopRef = useRef<ScreenCaptureLoop | null>(null);

  useEffect(() => {
    if (!isRecording || !screenAssistEnabled || !realtimeSessionId) {
      screenLoopRef.current?.stop();
      screenLoopRef.current = null;
      return;
    }

    let cancelled = false;

    void startScreenAnalysisLoop({
      sessionId: realtimeSessionId,
      getTranscript: () => transcriptSnapshotRef.current,
      onAnalysis: (analysis) => {
        if (cancelled) {
          return;
        }

        const text = [
          analysis.headline,
          analysis.analysis,
          analysis.suggestedAction,
        ]
          .filter(Boolean)
          .join("\n");

        useInterviewStore.getState().setScreenAnalysis(text);
      },
      onError: (message) => {
        if (!cancelled) {
          useInterviewStore.getState().setError(message);
        }
      },
    })
      .then((loop) => {
        if (cancelled) {
          loop.stop();
          return;
        }

        screenLoopRef.current = loop;
      })
      .catch((error) => {
        if (!cancelled) {
          useInterviewStore
            .getState()
            .setError(
              error instanceof Error ? error.message : "Screen assist failed.",
            );
        }
      });

    return () => {
      cancelled = true;
      screenLoopRef.current?.stop();
      screenLoopRef.current = null;
    };
  }, [isRecording, screenAssistEnabled, realtimeSessionId]);

  // Draggable and Resizable state
  const [size, setSize] = useState({ width: 380, height: 480 });
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [hasInitialized, setHasInitialized] = useState(false);
  const [resizeType, setResizeType] = useState<"right" | "bottom" | "both">(
    "both",
  );
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const [resizeStart, setResizeStart] = useState({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  });

  // Initialize position to bottom-right corner
  useEffect(() => {
    if (typeof window !== "undefined" && !hasInitialized && !isIframe) {
      const initialWidth = 380;
      const initialHeight = 480;
      const x = window.innerWidth - initialWidth - 24;
      const y = window.innerHeight - initialHeight - 24;
      setPosition({ x, y });
      setSize({ width: initialWidth, height: initialHeight });
      setHasInitialized(true);
    }
  }, [hasInitialized, isIframe]);

  // Send layout sync messages to parent (if inside iframe)
  useEffect(() => {
    if (isIframe && typeof window !== "undefined") {
      window.parent.postMessage(
        {
          type: "TED_LAYOUT_UPDATE",
          isRecording,
          isStealth,
          size,
        },
        "*",
      );
    }
  }, [isIframe, isRecording, isStealth, size]);

  // Listen for PING from parent window content script to trigger initial layout sync
  useEffect(() => {
    if (!isIframe) return;

    const handlePingMessage = (e: MessageEvent) => {
      if (e.data && e.data.type === "PING") {
        window.parent.postMessage(
          {
            type: "TED_LAYOUT_UPDATE",
            isRecording,
            isStealth,
            size,
          },
          "*",
        );
      }
    };

    window.addEventListener("message", handlePingMessage);
    return () => window.removeEventListener("message", handlePingMessage);
  }, [isIframe, isRecording, isStealth, size]);

  // Handle window resizing to keep the panel inside bounds
  useEffect(() => {
    if (isIframe) return;
    const handleWindowResize = () => {
      setPosition((prev) => {
        const maxX = window.innerWidth - size.width - 12;
        const maxY = window.innerHeight - size.height - 12;
        return {
          x: Math.max(12, Math.min(maxX, prev.x)),
          y: Math.max(12, Math.min(maxY, prev.y)),
        };
      });
    };
    window.addEventListener("resize", handleWindowResize);
    return () => window.removeEventListener("resize", handleWindowResize);
  }, [size, isIframe]);

  // Drag and Resize handler in window listeners
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (isDragging) {
        if (isIframe) {
          const deltaX = e.clientX - dragStart.x;
          const deltaY = e.clientY - dragStart.y;
          window.parent.postMessage({ type: "TED_DRAG", deltaX, deltaY }, "*");
          setDragStart({ x: e.clientX, y: e.clientY });
        } else {
          const newX = e.clientX - dragStart.x;
          const newY = e.clientY - dragStart.y;
          const clampedX = Math.max(
            12,
            Math.min(window.innerWidth - size.width - 12, newX),
          );
          const clampedY = Math.max(
            12,
            Math.min(window.innerHeight - size.height - 12, newY),
          );
          setPosition({ x: clampedX, y: clampedY });
        }
      } else if (isResizing) {
        if (isIframe) {
          const deltaX = e.clientX - resizeStart.x;
          const deltaY = e.clientY - resizeStart.y;
          window.parent.postMessage(
            { type: "TED_RESIZE", deltaX, deltaY, resizeType },
            "*",
          );
          setResizeStart({
            x: e.clientX,
            y: e.clientY,
            width: size.width,
            height: size.height,
          });
        } else {
          const deltaX = e.clientX - resizeStart.x;
          const deltaY = e.clientY - resizeStart.y;
          const minW = isStealth ? 200 : 300;
          const minH = isStealth ? 100 : 250;
          let newWidth = size.width;
          let newHeight = size.height;

          if (resizeType === "right" || resizeType === "both") {
            newWidth = Math.max(
              minW,
              Math.min(800, resizeStart.width + deltaX),
            );
          }
          if (resizeType === "bottom" || resizeType === "both") {
            newHeight = Math.max(
              minH,
              Math.min(850, resizeStart.height + deltaY),
            );
          }

          setSize({ width: newWidth, height: newHeight });
          setPosition((prev) => {
            const clampedX = Math.min(
              prev.x,
              window.innerWidth - newWidth - 12,
            );
            const clampedY = Math.min(
              prev.y,
              window.innerHeight - newHeight - 12,
            );
            return { x: clampedX, y: clampedY };
          });
        }
      }
    };

    const handleMouseUp = () => {
      setIsDragging(false);
      setIsResizing(false);
    };

    if (isDragging || isResizing) {
      window.addEventListener("mousemove", handleMouseMove);
      window.addEventListener("mouseup", handleMouseUp);
    }

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [
    isDragging,
    isResizing,
    dragStart,
    resizeStart,
    size,
    isStealth,
    resizeType,
    isIframe,
  ]);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return; // Left click only
    if ((e.target as HTMLElement).closest("button, input, textarea, select")) {
      return; // Ignore drag if interactive control clicked
    }

    setIsDragging(true);
    if (isIframe) {
      setDragStart({ x: e.clientX, y: e.clientY });
    } else {
      setDragStart({
        x: e.clientX - position.x,
        y: e.clientY - position.y,
      });
    }
    e.preventDefault();
  };

  const handleResizeMouseDown = (
    e: React.MouseEvent,
    type: "right" | "bottom" | "both" = "both",
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setIsResizing(true);
    setResizeType(type);
    if (isIframe) {
      setResizeStart({
        x: e.clientX,
        y: e.clientY,
        width: size.width,
        height: size.height,
      });
    } else {
      setResizeStart({
        x: e.clientX,
        y: e.clientY,
        width: size.width,
        height: size.height,
      });
    }
  };

  const toggleStealth = () => {
    if (!isStealth) {
      setSavedSize(size);
      const newStealthSize = { width: 240, height: 210 };
      setSize(newStealthSize);
      setIsStealth(true);
      if (isIframe) {
        window.parent.postMessage(
          { type: "TED_STEALTH_TOGGLE", isStealth: true, size: newStealthSize },
          "*",
        );
      }
    } else {
      setSize(savedSize);
      setIsStealth(false);
      if (isIframe) {
        window.parent.postMessage(
          { type: "TED_STEALTH_TOGGLE", isStealth: false, size: savedSize },
          "*",
        );
      }
    }
  };

  const toggleScreenAssist = () => {
    useInterviewStore.getState().setScreenAnalysis("");
    useInterviewStore.getState().setScreenAssistEnabled(!screenAssistEnabled);
  };

  const handleSolveProblem = async () => {
    const { realtimeSessionId: sessionId, isConnected: isLive } =
      useInterviewStore.getState();
    if (!sessionId || !isLive || isReadingProblemRef.current) return;

    isReadingProblemRef.current = true;
    setIsReadingProblem(true);
    setShowPastPairs(false);
    useInterviewStore.getState().setError(null);
    if (isStealth) {
      // Code does not fit into the regular compact size.
      const codeSize = { width: 400, height: 420 };
      setSize(codeSize);
      setPosition((prev) => ({
        x: Math.max(0, Math.min(prev.x, window.innerWidth - codeSize.width)),
        y: Math.max(0, Math.min(prev.y, window.innerHeight - codeSize.height)),
      }));
    }

    try {
      await solveScreenProblem(sessionId);
    } catch (err) {
      useInterviewStore
        .getState()
        .setError(err instanceof Error ? err.message : "Screen capture failed.");
    } finally {
      isReadingProblemRef.current = false;
      setIsReadingProblem(false);
    }
  };

  const solveProblemRef = useRef(handleSolveProblem);
  useEffect(() => {
    solveProblemRef.current = handleSolveProblem;
  });

  // The desktop app only claims the shortcut during a session, because other
  // apps use it for "Save as".
  useEffect(() => {
    const desktopControls = (window as any).desktopControls;
    if (!isRecording || !desktopControls?.setCodingShortcut) return;

    const unsubscribe = desktopControls.onCodingShortcut(() => {
      void solveProblemRef.current();
    });
    void desktopControls.setCodingShortcut(true).then((claimed: boolean) => {
      if (!claimed) {
        useInterviewStore
          .getState()
          .setError(
            "Another app uses Cmd/Ctrl+Shift+S. Use the code button next to the prompt instead.",
          );
      }
    });
    return () => {
      unsubscribe();
      void desktopControls.setCodingShortcut(false);
    };
  }, [isRecording]);

  const handleSnapScreen = async () => {
    if (!realtimeSessionId || snappingScreen) return;
    setSnappingScreen(true);
    try {
      if (screenLoopRef.current) {
        await screenLoopRef.current.captureNow();
      } else {
        const desktopRes = await analyzeDesktopScreenNow({
          sessionId: realtimeSessionId,
          transcript: transcriptSnapshotRef.current,
        });
        if (desktopRes) {
          const text = [
            desktopRes.headline,
            desktopRes.analysis,
            desktopRes.suggestedAction,
          ]
            .filter(Boolean)
            .join("\n");
          useInterviewStore.getState().setScreenAnalysis(text);
          if (!screenAssistEnabled) {
            useInterviewStore.getState().setScreenAssistEnabled(true);
          }
        } else {
          toggleScreenAssist();
        }
      }
    } catch (err) {
      useInterviewStore
        .getState()
        .setError(err instanceof Error ? err.message : "Screen capture failed.");
    } finally {
      setSnappingScreen(false);
    }
  };

  const handleSubmitPrompt = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = promptInput.trim();
    if (!trimmed || !onSendPrompt) return;
    onSendPrompt(trimmed);
    setPromptInput("");
  };

  const handleSelectMode = (mode: "interview" | "meeting") => {
    onSetMode?.(mode);
    setPhase("audio-check");
  };

  const handleStartSession = (audio: AudioEngine) => {
    let finalUrl = targetUrl.trim();
    if (finalUrl) {
      if (!/^https?:\/\//i.test(finalUrl)) {
        finalUrl = "https://" + finalUrl;
      }
      const desktopControls = (window as any).desktopControls;
      if (desktopControls?.navigateTo) {
        desktopControls.navigateTo(finalUrl);
      }
    }

    onStart(audio);
    setPhase("active");
  };

  // Phase 1: Show the standard initialization widget
  if (phase === "idle") {
    return (
      <div
        ref={panelRef}
        className={`${isIframe ? "absolute w-full h-full inset-0 flex items-center justify-center" : "fixed z-50 transition-all"}`}
        style={
          isIframe
            ? {}
            : {
                left: hasInitialized ? `${position.x}px` : "auto",
                top: hasInitialized ? `${position.y}px` : "auto",
                right: hasInitialized ? "auto" : "24px",
                bottom: hasInitialized ? "auto" : "24px",
                transition: isDragging ? "none" : "all 0.15s ease-out",
              }
        }
      >
        <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/95 backdrop-blur-xl border border-stone-200 shadow-md">
          <div
            onMouseDown={handleMouseDown}
            className="cursor-grab active:cursor-grabbing text-stone-400 hover:text-stone-600 p-1 rounded-md"
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <circle cx="9" cy="5" r="1" />
              <circle cx="9" cy="12" r="1" />
              <circle cx="9" cy="19" r="1" />
              <circle cx="15" cy="5" r="1" />
              <circle cx="15" cy="12" r="1" />
              <circle cx="15" cy="19" r="1" />
            </svg>
          </div>
          <button
            onClick={() => setPhase("mode-selection")}
            className="flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-stone-900 text-white hover:bg-stone-800 shadow-xs cursor-pointer transition-all active:scale-95 font-semibold text-xs tracking-wide whitespace-nowrap"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
            Start Ted
          </button>
        </div>
      </div>
    );
  }

  // Phase 2: Choose the session mode, then check the audio
  if (phase === "mode-selection" || phase === "audio-check") {
    return (
      <div
        ref={panelRef}
        className={`z-50 rounded-3xl overflow-hidden border select-none bg-white/95 backdrop-blur-2xl border-stone-200/90 shadow-xl ${isIframe ? "absolute w-full h-full inset-0" : "fixed"}`}
        style={
          isIframe
            ? { width: "100%", height: "100%", left: 0, top: 0 }
            : {
                width: `${size.width}px`,
                height: `${size.height}px`,
                left: hasInitialized ? `${position.x}px` : "auto",
                top: hasInitialized ? `${position.y}px` : "auto",
                right: hasInitialized ? "auto" : "24px",
                bottom: hasInitialized ? "auto" : "24px",
                transition: isDragging || isResizing ? "none" : "all 0.15s ease-out",
              }
        }
      >
        <div className="w-full h-full flex flex-col p-6 items-center justify-center relative">
          <div
            onMouseDown={handleMouseDown}
            className="absolute top-0 left-0 right-0 h-10 cursor-grab active:cursor-grabbing flex items-center justify-center"
          >
            <div className="w-8 h-1 bg-stone-300 rounded-full" />
          </div>

          <button
            onClick={() => setPhase("idle")}
            className="absolute top-4 right-4 text-stone-400 hover:text-stone-700 p-1.5 rounded-lg hover:bg-stone-100 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>

          <div className="mb-5 text-center">
            <h3 className="text-base font-bold text-stone-900 tracking-tight mb-1">
              {phase === "audio-check" ? "Audio Check" : "Choose Session Mode"}
            </h3>
            <p className="text-xs text-stone-500 max-w-[240px] leading-relaxed">
              {phase === "audio-check"
                ? "Make sure Ted can hear both sides before you start."
                : "Select how you would like Ted to assist your conversation today."}
            </p>
          </div>

          {phase === "audio-check" ? (
            <div className="w-full max-w-[300px]">
              <AudioCheck
                onStart={handleStartSession}
                onCancel={() => setPhase("mode-selection")}
              />
            </div>
          ) : (
          <>
          <GoalSelect className="w-full max-w-[260px] mb-3" />

          <div className="flex flex-col gap-3 w-full max-w-[260px]">
            <button
              onClick={() => handleSelectMode("interview")}
              className="flex items-center gap-3 w-full text-left p-3.5 rounded-2xl border border-stone-200 bg-white hover:border-orange-300 hover:bg-orange-50/40 text-stone-800 transition-all cursor-pointer group shadow-2xs"
            >
              <div className="p-2 rounded-xl bg-orange-100 text-orange-800">
                <Briefcase className="w-4 h-4" />
              </div>
              <div>
                <div className="text-xs font-semibold text-stone-900">Assistant Mode</div>
                <div className="text-[11px] text-stone-500 mt-0.5">
                  Interview speaking cues & guidance
                </div>
              </div>
            </button>

            <button
              onClick={() => handleSelectMode("meeting")}
              className="flex items-center gap-3 w-full text-left p-3.5 rounded-2xl border border-stone-200 bg-white hover:border-emerald-300 hover:bg-emerald-50/40 text-stone-800 transition-all cursor-pointer group shadow-2xs"
            >
              <div className="p-2 rounded-xl bg-emerald-100 text-emerald-800">
                <Coffee className="w-4 h-4" />
              </div>
              <div>
                <div className="text-xs font-semibold text-stone-900">Meeting Mode</div>
                <div className="text-[11px] text-stone-500 mt-0.5">
                  Comprehensive meeting notes
                </div>
              </div>
            </button>
          </div>
          </>
          )}
        </div>
      </div>
    );
  }

  // Phase 3: Active session configuration
  return (
    <>
      <style>{`
        @keyframes voiceWave {
          0%, 100% { height: 4px; }
          50% { height: 16px; }
        }
        .voice-bar {
          animation: voiceWave 1.2s ease-in-out infinite;
        }
        .voice-bar-1 { animation-delay: 0.1s; }
        .voice-bar-2 { animation-delay: 0.25s; }
        .voice-bar-3 { animation-delay: 0.4s; }
        .voice-bar-4 { animation-delay: 0.55s; }
        .voice-bar-5 { animation-delay: 0.7s; }
        .voice-bar-6 { animation-delay: 0.85s; }
        
        .voice-bar.paused {
          animation-play-state: paused;
          height: 4px;
        }

        .custom-scrollbar::-webkit-scrollbar {
          width: 5px;
          height: 5px;
        }
        .custom-scrollbar::-webkit-scrollbar-track {
          background: transparent;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background: #d6d3d1;
          border-radius: 99px;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover {
          background: #a8a29e;
        }
      `}</style>

      <div
        ref={panelRef}
        className={`z-50 rounded-3xl overflow-hidden border select-none transition-all duration-200 ease-out text-stone-900
          ${isIframe ? "absolute w-full h-full inset-0" : "fixed"}
          ${
            isStealth
              ? "bg-white/90 backdrop-blur-md border-stone-300 opacity-70 hover:opacity-100 shadow-md"
              : `bg-white/95 backdrop-blur-2xl border-stone-200/90 shadow-[0_20px_45px_-12px_rgba(0,0,0,0.12)]
                 ${
                   isAiResponding
                     ? "border-amber-300 ring-2 ring-amber-100"
                     : "border-stone-200"
                 }`
          }`}
        style={
          isIframe
            ? {
                width: "100%",
                height: "100%",
                left: 0,
                top: 0,
                transform: "none",
                transition: "border-color 0.3s ease",
              }
            : {
                width: `${size.width}px`,
                height: `${size.height}px`,
                left: hasInitialized ? `${position.x}px` : "auto",
                top: hasInitialized ? `${position.y}px` : "auto",
                right: hasInitialized ? "auto" : "24px",
                bottom: hasInitialized ? "auto" : "24px",
                transform: "none",
                transition:
                  isDragging || isResizing
                    ? "none"
                    : "all 0.15s ease-out, border-color 0.3s ease",
              }
        }
      >
        {/* Content container */}
        <div className={`relative z-10 w-full h-full flex flex-col ${isStealth ? "p-2.5" : "p-4"}`}>
          {/* Top Bar / Drag Handle */}
          <div
            onMouseDown={handleMouseDown}
            className="flex items-center justify-between mb-3 select-none cursor-grab active:cursor-grabbing p-1.5 -m-1.5 rounded-xl hover:bg-stone-100 transition-colors"
          >
            {/* Grip handle indicator */}
            <div className="absolute top-1.5 left-1/2 -translate-x-1/2 flex gap-1 pointer-events-none opacity-40">
              <span className="w-1 h-1 rounded-full bg-stone-400" />
              <span className="w-1 h-1 rounded-full bg-stone-400" />
              <span className="w-1 h-1 rounded-full bg-stone-400" />
            </div>

            {/* Listening Wave & Status Info */}
            <div className="flex items-center gap-2">
              <div className="flex items-end gap-0.75 h-4 px-1">
                <div
                  className={`w-0.75 rounded-full bg-orange-500 voice-bar voice-bar-1 ${!isConnected ? "paused" : ""}`}
                />
                <div
                  className={`w-0.75 rounded-full bg-amber-500 voice-bar voice-bar-2 ${!isConnected ? "paused" : ""}`}
                />
                <div
                  className={`w-0.75 rounded-full bg-amber-500 voice-bar voice-bar-3 ${!isConnected ? "paused" : ""}`}
                />
                <div
                  className={`w-0.75 rounded-full bg-emerald-500 voice-bar voice-bar-4 ${!isConnected ? "paused" : ""}`}
                />
                <div
                  className={`w-0.75 rounded-full bg-emerald-600 voice-bar voice-bar-5 ${!isConnected ? "paused" : ""}`}
                />
                <div
                  className={`w-0.75 rounded-full bg-blue-500 voice-bar voice-bar-6 ${!isConnected ? "paused" : ""}`}
                />
              </div>

              <div className="flex flex-col">
                <span className="font-semibold text-xs tracking-tight text-stone-900">
                  {isAiResponding ? (
                    <span className="text-amber-800 font-bold flex items-center gap-1.5">
                      Suggested Note Ready
                    </span>
                  ) : isStealth ? (
                    "Ted (Compact)"
                  ) : (
                    sessionMode === "meeting" ? "Meeting Notes" : "Interview Notes"
                  )}
                </span>
                {!isStealth && (
                  <span className="text-[9px] text-stone-600 uppercase font-medium tracking-wider -mt-0.5">
                    {isConnected ? `${status}` : "Disconnected"}
                  </span>
                )}
              </div>
            </div>

            {/* Window Controls */}
            <div className="flex items-center gap-1 relative z-20">
              {!isStealth && (
                <>
                  <button
                    onClick={() => onToggleMicTrigger?.(!micTriggersAi)}
                    className={`rounded-lg px-2 py-1 text-[10px] font-semibold transition-all border cursor-pointer flex items-center gap-1 ${
                      micTriggersAi
                        ? "text-orange-800 bg-orange-50 border-orange-200"
                        : "text-stone-500 bg-transparent border-transparent hover:text-stone-900 hover:bg-stone-100"
                    }`}
                    title={
                      micTriggersAi
                        ? "Solo Practice active: Mic speech triggers Ted"
                        : hasSystemAudio
                          ? "Dual-channel audio: System audio triggers Ted (click to also answer your mic)"
                          : "Click to let your microphone trigger Ted"
                    }
                  >
                    <Mic className="w-3 h-3" />
                    <span className="hidden sm:inline">
                      {micTriggersAi ? "Solo" : hasSystemAudio ? "Dual" : "Mic"}
                    </span>
                  </button>
                  <button
                    onClick={handleSnapScreen}
                    disabled={snappingScreen}
                    className="rounded-lg p-1.5 transition-all border border-transparent cursor-pointer text-stone-500 hover:text-blue-700 hover:bg-blue-50 disabled:opacity-40"
                    title="Capture & analyze screen now"
                  >
                    <Camera className={`w-3.5 h-3.5 ${snappingScreen ? "animate-pulse text-blue-600" : ""}`} />
                  </button>
                  <button
                    onClick={toggleScreenAssist}
                    className={`rounded-lg p-1.5 transition-all border border-transparent cursor-pointer flex items-center gap-1 ${
                      screenAssistEnabled
                        ? "text-blue-700 bg-blue-50 border-blue-200"
                        : "text-stone-500 hover:text-stone-900 hover:bg-stone-100"
                    }`}
                    title={screenAssistEnabled ? "Disable Auto Screen Assist" : "Enable Auto Screen Assist"}
                  >
                    <Monitor className="w-3.5 h-3.5" />
                    {screenAssistEnabled && (
                      <span className="w-1.5 h-1.5 rounded-full bg-blue-600 animate-pulse" />
                    )}
                  </button>
                  {conversationHistory.length > 1 && (
                    <button
                      onClick={() => setShowPastPairs((v) => !v)}
                      className={`rounded-lg px-1.5 py-1 text-[10px] font-semibold transition-all border cursor-pointer flex items-center gap-1 ${
                        showPastPairs
                          ? "text-stone-900 bg-stone-200 border-stone-300"
                          : "text-stone-500 border-transparent hover:text-stone-900 hover:bg-stone-100"
                      }`}
                      title="View previous Q&A in this session"
                    >
                      <HistoryIcon className="w-3 h-3" />
                      <span>{conversationHistory.length}</span>
                    </button>
                  )}
                </>
              )}
              <button
                onClick={toggleStealth}
                className="text-stone-500 hover:text-stone-900 hover:bg-stone-100 rounded-lg p-1.5 transition-all cursor-pointer"
                title={isStealth ? "Expand" : "Compact Mode"}
              >
                {isStealth ? (
                  <Maximize2 className="w-3.5 h-3.5" />
                ) : (
                  <EyeOff className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                onClick={() => {
                  // When the start failed there is no recording state change
                  // that would lead back to the start button.
                  setPhase("idle");
                  onStop();
                }}
                className="text-stone-500 hover:text-rose-600 hover:bg-rose-50 rounded-lg p-1.5 transition-all cursor-pointer"
                title="Stop Session"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Inline Error Alert */}
          {storeError && (
            <div className="mb-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-800 font-medium">
              {storeError}
            </div>
          )}

          {/* Screen Assist Display */}
          {screenAssistEnabled && screenAnalysis && !isStealth && (
            <div className="mb-2.5 rounded-2xl border border-blue-200/80 bg-blue-50/60 p-3 text-xs text-blue-950 shadow-2xs">
              <div className="mb-1 font-semibold text-blue-900 flex items-center gap-1.5">
                <Monitor className="w-3.5 h-3.5 text-blue-600" />
                Screen Context
              </div>
              <div className="whitespace-pre-line text-blue-900/80 leading-relaxed max-h-20 overflow-y-auto custom-scrollbar">
                {screenAnalysis}
              </div>
            </div>
          )}

          {/* Main Interview Q&A Layout */}
          {showPastPairs && !isStealth ? (
            <div className="flex-1 overflow-y-auto custom-scrollbar space-y-2.5 pr-1">
              {conversationHistory.map((pair, idx) => (
                <div
                  key={idx}
                  className="rounded-2xl border border-stone-200/90 bg-stone-50/80 p-3 space-y-1.5"
                >
                  <div className="text-[11px] font-semibold text-stone-700">
                    Q: {pair.question}
                  </div>
                  <div className="text-xs text-stone-900 bg-amber-50/80 border border-amber-200/70 rounded-xl p-2.5 leading-relaxed whitespace-pre-wrap">
                    <AnswerText text={pair.answer || "Answering..."} />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className={`flex-1 flex flex-col min-h-0 overflow-hidden ${isStealth ? "gap-2" : "gap-2.5"}`}>
              {/* Section 1: QUESTION / INPUT */}
              <div className={`flex-none rounded-2xl border border-stone-200/90 bg-stone-50/80 shadow-2xs ${isStealth ? "p-2" : "p-3"}`}>
                {!isStealth && (
                  <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-stone-600 mb-1 font-semibold select-none">
                    <span className="flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-stone-400" />
                      {sessionMode === "meeting" ? "Meeting Speech" : "Question"}
                      <QuestionBadge />
                    </span>
                    <span className="text-[9px] text-stone-400 font-normal whitespace-nowrap">
                      {hasSystemAudio ? "System + Mic" : micTriggersAi ? "Mic Practice" : "Mic Active"}
                    </span>
                  </div>
                )}
                <div className={`text-stone-800 whitespace-pre-wrap font-medium max-h-20 overflow-y-auto custom-scrollbar ${isStealth ? "text-[11px] leading-snug" : "text-xs leading-relaxed"}`}>
                  {partialTranscript
                    ? `${partialTranscript}...`
                    : currentQuestion ||
                      (sessionMode === "meeting"
                        ? "Listening to meeting audio..."
                        : "Waiting for question...")}
                </div>
              </div>

              {/* Section 2: ANSWER / NOTE */}
              <div className={`flex-1 flex flex-col rounded-2xl border border-amber-200/90 bg-amber-50/70 min-h-0 shadow-2xs ${isStealth ? "p-2" : "p-3"}`}>
                {!isStealth && (
                  <div className="flex items-center justify-between gap-2 flex-none select-none mb-1.5">
                    <span className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-amber-900 font-bold">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-600" />
                      {sessionMode === "meeting" ? "Live Notes" : "Suggested Response"}
                    </span>
                    <AnswerStyleToggle onChange={onSetAnswerStyle} />
                  </div>
                )}
                <div
                  ref={answerRef}
                  className={`flex-1 overflow-y-auto custom-scrollbar whitespace-pre-wrap text-stone-900 font-normal leading-relaxed ${isStealth ? "text-[11px] leading-snug" : "text-sm"}`}
                >
                  <AnswerText
                    text={
                      displayAnswer ||
                      "Notes and responses will stream here in real time."
                    }
                  />
                </div>
              </div>
            </div>
          )}

          {/* Quick Ask Prompt Bar */}
          {!isStealth && (
            <form onSubmit={handleSubmitPrompt} className="mt-2.5 flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleSolveProblem}
                disabled={!isConnected || isReadingProblem}
                className="p-2 rounded-xl border border-stone-200 bg-white text-stone-700 hover:text-stone-900 hover:bg-stone-100 disabled:opacity-40 cursor-pointer transition-colors"
                title="Solve the coding problem on screen (Cmd/Ctrl+Shift+S)"
                aria-label="Solve the coding problem on screen"
              >
                <Code2 className={`w-3.5 h-3.5 ${isReadingProblem ? "animate-pulse" : ""}`} />
              </button>
              <input
                type="text"
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                placeholder="Ask Ted or type a question..."
                className="flex-1 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-stone-800"
              />
              <button
                type="submit"
                disabled={!promptInput.trim() || !isConnected}
                className="p-2 rounded-xl bg-stone-900 text-white hover:bg-stone-800 disabled:opacity-40 cursor-pointer transition-colors"
                title="Send prompt"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            </form>
          )}

          <CoachingBar />

          {/* Hidden children */}
          <div className="hidden">{children}</div>
        </div>

        {/* Resize Handles */}
        {!isStealth && (
          <>
            {/* Right edge resizer */}
            <div
              onMouseDown={(e) => handleResizeMouseDown(e, "right")}
              className="absolute top-0 right-0 bottom-4 w-1.5 cursor-ew-resize hover:bg-stone-300 active:bg-stone-400 z-100 transition-colors"
              title="Drag to resize width"
            />
            {/* Bottom edge resizer */}
            <div
              onMouseDown={(e) => handleResizeMouseDown(e, "bottom")}
              className="absolute bottom-0 left-0 right-4 h-1.5 cursor-ns-resize hover:bg-stone-300 active:bg-stone-400 z-100 transition-colors"
              title="Drag to resize height"
            />
            {/* Bottom-right diagonal corner resizer */}
            <div
              onMouseDown={(e) => handleResizeMouseDown(e, "both")}
              className="absolute bottom-0 right-0 w-4 h-4 cursor-se-resize flex items-end justify-end p-0.5 z-101 group/resize hover:bg-stone-200 active:bg-stone-300 rounded-br-2xl transition-colors"
              title="Drag to resize size"
            >
              <svg
                width="8"
                height="8"
                viewBox="0 0 8 8"
                className="text-stone-400 group-hover/resize:text-stone-700 transition-colors pointer-events-none"
              >
                <line
                  x1="8"
                  y1="0"
                  x2="0"
                  y2="8"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                />
                <line
                  x1="8"
                  y1="4"
                  x2="4"
                  y2="8"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                />
              </svg>
            </div>
          </>
        )}
      </div>
    </>
  );
}
