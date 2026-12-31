(() => {
  "use strict";

  const STORAGE_KEY = "coffee46_settings_v4";
  const ABSORPTION_FACTOR = 2; // コーヒー粉が吸収・保持する湯量目安（粉重量の約2倍）
  const MIN_RATIO = 8;
  const MAX_RATIO = 20;
  const RING_CIRCUMFERENCE = 2 * Math.PI * 98; // 615.752...

  const DEFAULT_SETTINGS = {
    dose: 10,
    ratio: 18,         // 10g × 18 = 総湯量180ml（吸水 約20ml → カップ出来上がり 約160ml）
    tasteSplitPct: 50, // 1投目の割合（最初の40%の中での%）
    strength: 3,       // 後半60%の投数（1: 薄い, 2: 濃い, 3: より濃い）
    soundEnabled: true,
  };

  // philocoffea 4:6メソッド基本モデル (20g / 300g / 5投 / 3:30)
  const TIMING_MODELS = {
    3: [0, 45, 90, 130, 160, 210],
    2: [0, 45, 90, 145, 210],
    1: [0, 45, 90, 210],
  };

  const elements = {
    setupView: document.getElementById("setupView"),
    timerView: document.getElementById("timerView"),
    soundToggleBtn: document.getElementById("soundToggleBtn"),
    soundIcon: document.getElementById("soundIcon"),

    summaryTotal: document.getElementById("summaryTotal"),
    summaryFirst40: document.getElementById("summaryFirst40"),
    summaryLast60: document.getElementById("summaryLast60"),
    summaryMeta: document.getElementById("summaryMeta"),
    summaryYield: document.getElementById("summaryYield"),

    doseInput: document.getElementById("doseInput"),
    doseMinus: document.getElementById("doseMinus"),
    dosePlus: document.getElementById("dosePlus"),
    ratioInput: document.getElementById("ratioInput"),
    ratioMinus: document.getElementById("ratioMinus"),
    ratioPlus: document.getElementById("ratioPlus"),

    tasteLabel: document.getElementById("tasteLabel"),
    tasteButtons: Array.from(document.querySelectorAll("[data-taste]")),
    tasteSplit1: document.getElementById("tasteSplit1"),
    tasteSplit2: document.getElementById("tasteSplit2"),
    tasteRatioSlider: document.getElementById("tasteRatioSlider"),
    tasteHint: document.getElementById("tasteHint"),

    strengthLabel: document.getElementById("strengthLabel"),
    strengthButtons: Array.from(document.querySelectorAll("[data-strength]")),
    strengthHint: document.getElementById("strengthHint"),

    setupTimeline: document.getElementById("setupTimeline"),
    startBrewBtn: document.getElementById("startBrewBtn"),

    timerHero: document.getElementById("timerHero"),
    currentStepBadge: document.getElementById("currentStepBadge"),
    wakeLockBadge: document.getElementById("wakeLockBadge"),
    ringProgress: document.getElementById("ringProgress"),
    elapsedDisplay: document.getElementById("elapsedDisplay"),
    countdownDisplay: document.getElementById("countdownDisplay"),
    currentPourAmount: document.getElementById("currentPourAmount"),
    currentCumulativeAmount: document.getElementById("currentCumulativeAmount"),
    targetTotalAmount: document.getElementById("targetTotalAmount"),
    stepInstruction: document.getElementById("stepInstruction"),
    pauseResumeBtn: document.getElementById("pauseResumeBtn"),
    nextStepBtn: document.getElementById("nextStepBtn"),
    resetToSetupBtn: document.getElementById("resetToSetupBtn"),
    timerTimeline: document.getElementById("timerTimeline"),
  };

  const state = {
    settings: loadSettings(),
    plan: null,
    timerId: null,
    running: false,
    finished: false,
    elapsedMs: 0,
    lastTickMs: 0,
    currentStepIndex: 0,
    lastCountdownBeepSec: null,
    audioCtx: null,
    wakeLock: null,
  };

  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_SETTINGS };
      const parsed = JSON.parse(raw);
      return {
        dose: clamp(Number(parsed.dose) || DEFAULT_SETTINGS.dose, 5, 60),
        ratio: clamp(Number(parsed.ratio) || DEFAULT_SETTINGS.ratio, MIN_RATIO, MAX_RATIO),
        tasteSplitPct: clamp(Math.round(Number(parsed.tasteSplitPct) || DEFAULT_SETTINGS.tasteSplitPct), 30, 70),
        strength: [1, 2, 3].includes(Number(parsed.strength)) ? Number(parsed.strength) : DEFAULT_SETTINGS.strength,
        soundEnabled: parsed.soundEnabled !== false,
      };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.settings));
    } catch {
      // Ignore storage quota or private mode errors.
    }
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function formatTime(totalSeconds) {
    const safe = Math.max(0, Math.floor(totalSeconds));
    const minutes = Math.floor(safe / 60);
    const seconds = safe % 60;
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
  }

  function computePlan(settings) {
    const total = Math.round(settings.dose * settings.ratio);
    const first40 = Math.round(total * 0.4);
    const last60 = total - first40;

    const pour1 = Math.round((first40 * settings.tasteSplitPct) / 100);
    const pour2 = first40 - pour1;

    const strengthCount = settings.strength;
    const baseLastPour = Math.floor(last60 / strengthCount);
    const remainder = last60 - baseLastPour * strengthCount;

    const pours = [pour1, pour2];
    for (let i = 0; i < strengthCount; i += 1) {
      pours.push(baseLastPour + (i === strengthCount - 1 ? remainder : 0));
    }

    const timings = TIMING_MODELS[strengthCount] || TIMING_MODELS[3];
    const finishTime = timings[timings.length - 1];

    let cumulative = 0;
    const steps = pours.map((amount, index) => {
      cumulative += amount;
      const startTime = timings[index];
      const endTime = timings[index + 1];
      const phase = index < 2 ? "味" : "濃度";
      return {
        index,
        kind: "pour",
        label: `${index + 1}投目（${phase}）`,
        amount,
        cumulative,
        startTime,
        endTime,
      };
    });

    steps.push({
      index: steps.length,
      kind: "finish",
      label: "ドリッパーを外す",
      amount: 0,
      cumulative: total,
      startTime: finishTime,
      endTime: finishTime,
    });

    return {
      total,
      first40,
      last60,
      pourCount: pours.length,
      finishTime,
      steps,
    };
  }

  function getTasteInfo(pour1, pour2) {
    if (pour1 < pour2) {
      return {
        preset: "sweet",
        label: "より甘く",
        hint: "1投目を少なくすると、甘さが際立つ仕上がりになります。",
      };
    }
    if (pour1 > pour2) {
      return {
        preset: "bright",
        label: "より明るく",
        hint: "1投目を多くすると、酸味が明るく爽やかな仕上がりになります。",
      };
    }
    return {
      preset: "basic",
      label: "ベーシック",
      hint: "1投目と2投目を同じ量にする、標準のバランスです。",
    };
  }

  function getStrengthInfo(strength) {
    if (strength === 1) {
      return {
        label: "薄い",
        hint: "60%を1回で注ぎます。軽め・すっきりめにしたいとき向けです。",
      };
    }
    if (strength === 2) {
      return {
        label: "濃い",
        hint: "60%を2回に分けて注ぎます。深煎りで少し軽めにしたいときにもおすすめです。",
      };
    }
    return {
      label: "より濃い",
      hint: "中粗挽き〜粗挽きのおすすめ設定です（60%を3回に分けて注ぎます）。",
    };
  }

  function renderTimeline(container, steps, activeIndex = -1, showDone = false) {
    container.innerHTML = "";
    steps.forEach((step, idx) => {
      const li = document.createElement("li");
      li.className = "timeline-item";
      if (showDone && idx < activeIndex) li.classList.add("done");
      if (idx === activeIndex) li.classList.add("active");

      const timeEl = document.createElement("span");
      timeEl.className = "timeline-time";
      timeEl.textContent = formatTime(step.startTime);

      const labelEl = document.createElement("span");
      labelEl.className = "timeline-label";
      labelEl.textContent = step.label;

      const metaEl = document.createElement("span");
      metaEl.className = "timeline-meta";
      if (step.kind === "pour") {
        metaEl.innerHTML = `+${step.amount}ml<small>計 ${step.cumulative}ml</small>`;
      } else {
        metaEl.innerHTML = `完了<small>計 ${step.cumulative}ml</small>`;
      }

      li.append(timeEl, labelEl, metaEl);
      container.appendChild(li);
    });
  }

  function renderSetup() {
    state.plan = computePlan(state.settings);
    const { total, first40, last60, pourCount, finishTime, steps } = state.plan;
    const pour1 = steps[0].amount;
    const pour2 = steps[1].amount;

    elements.doseInput.value = String(state.settings.dose);
    elements.ratioInput.value = String(state.settings.ratio);
    elements.tasteRatioSlider.value = String(state.settings.tasteSplitPct);

    elements.summaryTotal.textContent = String(total);
    elements.summaryFirst40.textContent = String(first40);
    elements.summaryLast60.textContent = String(last60);
    elements.summaryMeta.textContent = `${pourCount}回注ぎ ・ 完了目安 ${formatTime(finishTime)}`;
    const absorbed = Math.round(state.settings.dose * ABSORPTION_FACTOR);
    const estimatedYield = Math.max(0, total - absorbed);
    if (elements.summaryYield) {
      elements.summaryYield.textContent = `出来上がり目安 約${estimatedYield}ml（粉の吸水 約${absorbed}ml除く）`;
    }

    const tasteInfo = getTasteInfo(pour1, pour2);
    elements.tasteLabel.textContent = tasteInfo.label;
    elements.tasteSplit1.textContent = `${pour1}ml`;
    elements.tasteSplit2.textContent = `${pour2}ml`;
    elements.tasteHint.textContent = tasteInfo.hint;
    elements.tasteButtons.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.taste === tasteInfo.preset);
    });

    const strengthInfo = getStrengthInfo(state.settings.strength);
    elements.strengthLabel.textContent = strengthInfo.label;
    elements.strengthHint.textContent = strengthInfo.hint;
    elements.strengthButtons.forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.strength) === state.settings.strength);
    });

    elements.soundIcon.textContent = state.settings.soundEnabled ? "🔔" : "🔕";
    elements.soundToggleBtn.classList.toggle("muted", !state.settings.soundEnabled);

    renderTimeline(elements.setupTimeline, steps);
  }

  function updateSetting(patch) {
    state.settings = { ...state.settings, ...patch };
    saveSettings();
    renderSetup();
  }

  // Web Audio notifications
  function ensureAudioContext() {
    if (!state.settings.soundEnabled) return null;
    if (!state.audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      state.audioCtx = new AudioCtx();
    }
    if (state.audioCtx.state === "suspended") {
      state.audioCtx.resume().catch(() => {});
    }
    return state.audioCtx;
  }

  function playTone(freq, durationSec, volume = 0.22, startOffsetSec = 0) {
    const ctx = ensureAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime + startOffsetSec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  }

  function playTickBeep() {
    playTone(620, 0.08, 0.14);
  }

  function playPourCue() {
    playTone(880, 0.18, 0.24, 0);
    playTone(1174.66, 0.24, 0.2, 0.14);
    flashHero();
  }

  function playFinishCue() {
    playTone(587.33, 0.18, 0.22, 0);
    playTone(783.99, 0.2, 0.22, 0.16);
    playTone(1046.5, 0.42, 0.24, 0.34);
    flashHero();
  }

  function flashHero() {
    elements.timerHero.classList.remove("flash");
    void elements.timerHero.offsetWidth;
    elements.timerHero.classList.add("flash");
    window.setTimeout(() => {
      elements.timerHero.classList.remove("flash");
    }, 550);
  }

  // Screen Wake Lock (iOS 18.4+ PWA / Safari 16.4+)
  async function requestWakeLock() {
    if (!("wakeLock" in navigator)) {
      elements.wakeLockBadge.textContent = "自動消灯注意";
      elements.wakeLockBadge.classList.remove("on");
      return;
    }
    try {
      state.wakeLock = await navigator.wakeLock.request("screen");
      elements.wakeLockBadge.textContent = "画面維持 ON";
      elements.wakeLockBadge.classList.add("on");
      state.wakeLock.addEventListener("release", () => {
        elements.wakeLockBadge.textContent = "画面維持 OFF";
        elements.wakeLockBadge.classList.remove("on");
      });
    } catch {
      elements.wakeLockBadge.textContent = "画面維持 OFF";
      elements.wakeLockBadge.classList.remove("on");
    }
  }

  async function releaseWakeLock() {
    if (state.wakeLock) {
      try {
        await state.wakeLock.release();
      } catch {
        // Ignore release errors.
      }
      state.wakeLock = null;
    }
    elements.wakeLockBadge.textContent = "画面維持";
    elements.wakeLockBadge.classList.remove("on");
  }

  // Timer Logic
  function switchView(mode) {
    const isTimer = mode === "timer";
    elements.setupView.classList.toggle("active", !isTimer);
    elements.setupView.hidden = isTimer;
    elements.timerView.classList.toggle("active", isTimer);
    elements.timerView.hidden = !isTimer;
  }

  function startBrew() {
    state.plan = computePlan(state.settings);
    state.elapsedMs = 0;
    state.currentStepIndex = 0;
    state.finished = false;
    state.running = true;
    state.lastCountdownBeepSec = null;
    state.lastTickMs = performance.now();

    ensureAudioContext();
    requestWakeLock();
    switchView("timer");
    playPourCue();
    renderTimer();

    if (state.timerId) window.clearInterval(state.timerId);
    state.timerId = window.setInterval(tick, 100);
  }

  function tick() {
    if (!state.running || state.finished) return;
    const now = performance.now();
    state.elapsedMs += now - state.lastTickMs;
    state.lastTickMs = now;

    const elapsedSec = state.elapsedMs / 1000;
    const steps = state.plan.steps;

    // ステップ到達チェック
    while (
      state.currentStepIndex < steps.length - 1 &&
      elapsedSec >= steps[state.currentStepIndex + 1].startTime
    ) {
      state.currentStepIndex += 1;
      state.lastCountdownBeepSec = null;
      const step = steps[state.currentStepIndex];
      if (step.kind === "finish") {
        completeBrew();
        return;
      }
      playPourCue();
    }

    // 次の注湯3秒前の予告音
    const nextStep = steps[state.currentStepIndex + 1];
    if (nextStep) {
      const remaining = Math.ceil(nextStep.startTime - elapsedSec);
      if (remaining >= 1 && remaining <= 3 && remaining !== state.lastCountdownBeepSec) {
        state.lastCountdownBeepSec = remaining;
        playTickBeep();
      }
    }

    renderTimer();
  }

  function completeBrew() {
    state.finished = true;
    state.running = false;
    if (state.timerId) {
      window.clearInterval(state.timerId);
      state.timerId = null;
    }
    state.elapsedMs = state.plan.finishTime * 1000;
    state.currentStepIndex = state.plan.steps.length - 1;
    playFinishCue();
    renderTimer();
  }

  function togglePauseResume() {
    if (state.finished) {
      startBrew();
      return;
    }
    state.running = !state.running;
    if (state.running) {
      state.lastTickMs = performance.now();
      ensureAudioContext();
      requestWakeLock();
    }
    renderTimer();
  }

  function advanceToNextStep() {
    if (!state.plan || state.finished) return;
    const nextIdx = state.currentStepIndex + 1;
    if (nextIdx >= state.plan.steps.length - 1) {
      completeBrew();
      return;
    }
    state.currentStepIndex = nextIdx;
    state.elapsedMs = state.plan.steps[nextIdx].startTime * 1000;
    state.lastTickMs = performance.now();
    state.lastCountdownBeepSec = null;
    playPourCue();
    renderTimer();
  }

  function resetToSetup() {
    if (state.running && !window.confirm("抽出を終了して設定画面に戻りますか？")) {
      return;
    }
    if (state.timerId) {
      window.clearInterval(state.timerId);
      state.timerId = null;
    }
    state.running = false;
    state.finished = false;
    releaseWakeLock();
    switchView("setup");
    renderSetup();
  }

  function renderTimer() {
    const plan = state.plan;
    if (!plan) return;
    const steps = plan.steps;
    const step = steps[state.currentStepIndex];
    const nextStep = steps[state.currentStepIndex + 1];
    const elapsedSec = state.elapsedMs / 1000;

    elements.elapsedDisplay.textContent = formatTime(elapsedSec);
    elements.targetTotalAmount.textContent = String(plan.total);

    if (step.kind === "pour") {
      elements.currentStepBadge.textContent = `${state.currentStepIndex + 1} / ${plan.pourCount} 投目`;
      elements.currentPourAmount.innerHTML = `+${step.amount}<small>ml</small>`;
      elements.currentCumulativeAmount.textContent = String(step.cumulative);
      elements.stepInstruction.textContent = `合計 ${step.cumulative}ml までお湯を注いでください`;
    } else {
      elements.currentStepBadge.textContent = "抽出完了";
      elements.currentPourAmount.innerHTML = `0<small>ml</small>`;
      elements.currentCumulativeAmount.textContent = String(plan.total);
      elements.stepInstruction.textContent = "ドリッパーを外して完成です！";
    }

    if (state.finished) {
      elements.countdownDisplay.textContent = "おつかれさまでした";
      elements.pauseResumeBtn.textContent = "もう一度";
      elements.nextStepBtn.disabled = true;
      elements.nextStepBtn.textContent = "完了";
    } else if (nextStep) {
      const rem = Math.max(0, Math.ceil(nextStep.startTime - elapsedSec));
      const nextLabel = nextStep.kind === "finish" ? "外すまで" : "次まで";
      elements.countdownDisplay.textContent = `${nextLabel} ${formatTime(rem)}`;
      elements.pauseResumeBtn.textContent = state.running ? "一時停止" : "再開";
      elements.nextStepBtn.disabled = false;
      elements.nextStepBtn.textContent = nextStep.kind === "finish" ? "抽出を完了" : "次の注湯へ";
    }

    const totalRatio = clamp(elapsedSec / plan.finishTime, 0, 1);
    elements.ringProgress.style.strokeDasharray = String(RING_CIRCUMFERENCE);
    elements.ringProgress.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - totalRatio));

    renderTimeline(elements.timerTimeline, steps, state.currentStepIndex, true);
  }

  // Events
  elements.soundToggleBtn.addEventListener("click", () => {
    updateSetting({ soundEnabled: !state.settings.soundEnabled });
    if (state.settings.soundEnabled) {
      ensureAudioContext();
      playTickBeep();
    }
  });

  elements.doseMinus.addEventListener("click", () => {
    updateSetting({ dose: clamp(Math.round((state.settings.dose - 1) * 10) / 10, 5, 60) });
  });
  elements.dosePlus.addEventListener("click", () => {
    updateSetting({ dose: clamp(Math.round((state.settings.dose + 1) * 10) / 10, 5, 60) });
  });
  elements.doseInput.addEventListener("change", () => {
    const val = Number(elements.doseInput.value);
    updateSetting({ dose: clamp(Number.isFinite(val) ? val : 20, 5, 60) });
  });

  elements.ratioMinus.addEventListener("click", () => {
    updateSetting({ ratio: clamp(Math.round((state.settings.ratio - 0.5) * 10) / 10, MIN_RATIO, MAX_RATIO) });
  });
  elements.ratioPlus.addEventListener("click", () => {
    updateSetting({ ratio: clamp(Math.round((state.settings.ratio + 0.5) * 10) / 10, MIN_RATIO, MAX_RATIO) });
  });
  elements.ratioInput.addEventListener("change", () => {
    const val = Number(elements.ratioInput.value);
    updateSetting({ ratio: clamp(Number.isFinite(val) ? val : DEFAULT_SETTINGS.ratio, MIN_RATIO, MAX_RATIO) });
  });

  elements.tasteButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const preset = btn.dataset.taste;
      // 300g(40%=120g)のとき 50/70, 60/60, 70/50 になる比率
      const map = { sweet: 42, basic: 50, bright: 58 };
      updateSetting({ tasteSplitPct: map[preset] ?? 50 });
    });
  });

  elements.tasteRatioSlider.addEventListener("input", () => {
    updateSetting({ tasteSplitPct: clamp(Number(elements.tasteRatioSlider.value), 30, 70) });
  });

  elements.strengthButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      updateSetting({ strength: Number(btn.dataset.strength) });
    });
  });

  elements.startBrewBtn.addEventListener("click", startBrew);
  elements.pauseResumeBtn.addEventListener("click", togglePauseResume);
  elements.nextStepBtn.addEventListener("click", advanceToNextStep);
  elements.resetToSetupBtn.addEventListener("click", resetToSetup);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.running) {
      requestWakeLock();
    }
  });

  // Service Worker registration
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register("./sw.js", { updateViaCache: "none" })
        .then((reg) => reg.update().catch(() => {}))
        .catch(() => {});
    });
  }

  renderSetup();
})();
