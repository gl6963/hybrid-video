#!/usr/bin/env python3
"""
mech-sfx.py — 精密工业/机械拟音程序化合成器与两遍精确响度终混器（零外部依赖，仅标准库 + ffmpeg）。
通过 True Two-Pass EBU R128 loudnorm 将输出稳态锁定在目标 -14.0 LUFS / <= -1.8 dBTP，
彻底避免单遍 loudnorm 漂移至 -15.5 LUFS 触发 QA 失败与后续 MP4 音轨重封装风险。

用法:
  python mech-sfx.py --voice <voice.wav> --cues <sfx_cues.json> --out <final.wav>
                     [--duration <sec>] [--sfx-out <sfx.wav>] [--sfx-vol 0.32]
                     [--target-i -14.0] [--target-tp -1.8] [--target-lra 11]
"""

import argparse
import json
import math
import random
import re
import struct
import subprocess
import tempfile
import wave
from pathlib import Path

SR = 48000


def env_ad(t, a, d):
    if t < 0 or t > a + d:
        return 0.0
    if t < a:
        return t / max(1e-5, a)
    return math.exp(-4.5 * (t - a) / max(1e-5, d))


def synth_event(etype: str, dur: float, gain: float, seed: int):
    rng = random.Random(seed)
    n = max(1, int(dur * SR))
    buf = [0.0] * n

    if etype == "servo_glide":
        for i in range(n):
            t = i / SR
            u = t / max(1e-4, dur)
            f = 150.0 + 130.0 * math.sin(u * math.pi)
            e = math.sin(u * math.pi) ** 1.4
            hum = 0.55 * math.sin(2 * math.pi * f * t) + 0.25 * math.sin(2 * math.pi * (f * 2.02) * t)
            air = (rng.uniform(-1, 1)) * 0.14
            buf[i] = (hum + air) * e * gain

    elif etype == "turbine_rev":
        phase = 0.0
        for i in range(n):
            t = i / SR
            u = t / max(1e-4, dur)
            f = 110.0 + 380.0 * (u ** 1.8)
            phase += 2 * math.pi * f / SR
            e = min(1.0, u * 5.0) * (1.0 - max(0.0, (u - 0.92) / 0.08))
            buf[i] = (0.5 * math.sin(phase) + 0.22 * math.sin(phase * 2.5) + 0.08 * rng.uniform(-1, 1)) * e * gain * 0.55

    elif etype == "hydraulic_clamp":
        lp = 0.0
        for i in range(n):
            t = i / SR
            f_sub = 42.0 + 68.0 * math.exp(-t * 28.0)
            sub = math.sin(2 * math.pi * f_sub * t) * math.exp(-t * 14.0) * 0.85
            clank = (
                0.35 * math.sin(2 * math.pi * 840 * t)
                + 0.25 * math.sin(2 * math.pi * 1680 * t)
                + 0.20 * math.sin(2 * math.pi * 2410 * t)
            ) * math.exp(-t * 24.0)
            raw_n = rng.uniform(-1, 1)
            lp = lp * 0.65 + raw_n * 0.35
            hp = raw_n - lp
            sparks = hp * env_ad(t, 0.015, max(0.18, dur * 0.65)) * 0.42
            buf[i] = (sub + clank + sparks) * gain

    elif etype == "ratchet_clicks":
        ticks = max(4, int(dur * 8.5))
        for k in range(ticks):
            t0 = int((k / ticks) * (n - int(0.03 * SR)))
            tlen = min(int(0.028 * SR), n - t0)
            for j in range(tlen):
                tj = j / SR
                e = math.exp(-tj * 170.0)
                s = (0.55 * math.sin(2 * math.pi * (1900 + (k % 3) * 140) * tj) + 0.45 * rng.uniform(-1, 1)) * e
                buf[t0 + j] += s * gain * 0.72

    elif etype in ("metal_lock", "airlock_clunk"):
        for i in range(n):
            t = i / SR
            f0 = 58.0 if etype == "airlock_clunk" else 88.0
            body = math.sin(2 * math.pi * (f0 + 45.0 * math.exp(-t * 30.0)) * t) * math.exp(-t * 12.0) * 0.8
            click = (math.sin(2 * math.pi * 1420 * t) + 0.6 * math.sin(2 * math.pi * 2680 * t)) * math.exp(-t * 42.0) * 0.35
            thump_tail = rng.uniform(-1, 1) * math.exp(-t * 22.0) * 0.16
            buf[i] = (body + click + thump_tail) * gain

    elif etype == "meter_charge":
        steps = max(3, int(dur * 12))
        for k in range(steps):
            t0 = int((k / steps) * (n - int(0.03 * SR)))
            tlen = min(int(0.035 * SR), n - t0)
            freq = 620.0 + k * 55.0
            for j in range(tlen):
                tj = j / SR
                e = math.exp(-tj * 95.0)
                buf[t0 + j] += math.sin(2 * math.pi * freq * tj) * e * gain * 0.45

    elif etype == "rod_thud":
        for i in range(n):
            t = i / SR
            u = t / max(1e-4, dur)
            hum = math.sin(2 * math.pi * (95.0 - 38.0 * u) * t) * math.sin(u * math.pi) * 0.55
            impact_t = t - dur * 0.68
            thud = 0.0
            if impact_t > 0:
                thud = (math.sin(2 * math.pi * 52.0 * impact_t) * 0.9 + 0.25 * math.sin(2 * math.pi * 310 * impact_t)) * math.exp(-impact_t * 9.0)
            buf[i] = (hum + thud) * gain

    elif etype == "alert_ping":
        for p in (0.0, 0.14):
            t0 = int(p * SR)
            tlen = min(int(0.11 * SR), max(0, n - t0))
            for j in range(tlen):
                tj = j / SR
                e = env_ad(tj, 0.004, 0.09)
                buf[t0 + j] += (0.75 * math.sin(2 * math.pi * 1320 * tj) + 0.25 * math.sin(2 * math.pi * 1980 * tj)) * e * gain * 0.55

    elif etype == "weld_sparks":
        lp = 0.0
        for i in range(n):
            t = i / SR
            u = t / max(1e-4, dur)
            raw_n = rng.uniform(-1, 1)
            lp = lp * 0.5 + raw_n * 0.5
            hp = raw_n - lp
            crackle = 1.0 if rng.random() < 0.08 else 0.25
            e = math.sin(u * math.pi) ** 0.7
            buzz = 0.18 * math.sin(2 * math.pi * 120 * t)
            buf[i] = (hp * crackle * 0.8 + buzz) * e * gain

    elif etype == "gear_mesh":
        for k in range(5):
            t0 = int(k * 0.055 * SR)
            tlen = min(int(0.03 * SR), max(0, n - t0))
            for j in range(tlen):
                tj = j / SR
                e = math.exp(-tj * 130.0)
                buf[t0 + j] += (0.6 * math.sin(2 * math.pi * (1100 + k * 90) * tj) + 0.3 * rng.uniform(-1, 1)) * e * gain * 0.65

    elif etype == "paper_zip":
        lp = 0.0
        for i in range(n):
            t = i / SR
            u = t / max(1e-4, dur)
            raw_n = rng.uniform(-1, 1)
            lp = lp * 0.78 + raw_n * 0.22
            e = math.sin(u * math.pi) ** 1.2
            buf[i] = (raw_n - lp) * e * gain * 0.35

    return buf


def probe_duration(p: Path) -> float:
    out = subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", str(p)
    ], text=True).strip()
    return float(out)


def two_pass_loudnorm(in_wav: Path, out_wav: Path, target_i: float, target_tp: float, target_lra: float):
    """Run exact two-pass EBU R128 linear loudnorm via ffmpeg."""
    p1 = subprocess.run([
        "ffmpeg", "-nostdin", "-hide_banner", "-y", "-i", str(in_wav),
        "-af", f"loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}:print_format=json",
        "-f", "null", "-"
    ], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if p1.returncode != 0:
        raise RuntimeError(f"loudnorm pass 1 failed: {p1.stderr[-400:]}")

    m = re.search(r"\{\s*\"input_i\"\s*:.*?\}", p1.stderr, re.S)
    stats = json.loads(m.group(0)) if m else None

    if stats and stats.get("input_i") not in (None, "-inf", "inf"):
        af2 = (
            f"loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}"
            f":measured_I={stats['input_i']}"
            f":measured_TP={stats['input_tp']}"
            f":measured_LRA={stats['input_lra']}"
            f":measured_thresh={stats['input_thresh']}"
            f":offset={stats['target_offset']}"
            f":linear=true:print_format=summary"
        )
    else:
        af2 = f"loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}"

    p2 = subprocess.run([
        "ffmpeg", "-nostdin", "-hide_banner", "-y", "-i", str(in_wav),
        "-af", af2,
        "-ar", str(SR), "-ac", "1", "-c:a", "pcm_s16le", str(out_wav)
    ], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if p2.returncode != 0:
        raise RuntimeError(f"loudnorm pass 2 failed: {p2.stderr[-400:]}")

    # Measure final ebur128 integrated loudness + true peak for transparent verification
    def measure_lufs(p: Path):
        chk = subprocess.run([
            "ffmpeg", "-nostdin", "-hide_banner", "-i", str(p),
            "-af", "ebur128=peak=true", "-f", "null", "-"
        ], capture_output=True, text=True, encoding="utf-8", errors="replace")
        sum_idx = chk.stderr.rfind("Summary:")
        tail = chk.stderr[sum_idx:] if sum_idx >= 0 else chk.stderr
        mi = re.search(r"I:\s+(-?[\d.]+)\s+LUFS", tail)
        mtp = re.search(r"Peak:\s+(-?[\d.]+)\s+dBFS", tail)
        return (float(mi.group(1)) if mi else None, float(mtp.group(1)) if mtp else None)

    meas_i, meas_tp = measure_lufs(out_wav)
    # Closed-loop trim: if high crest-factor voice caused linear loudnorm to back off >0.35 dB from target_i,
    # apply exact gain delta + transparent true-peak limiter so output lands squarely at -14.0 +/- 0.2 LUFS.
    if meas_i is not None and abs(meas_i - target_i) > 0.35:
        delta = max(-6.0, min(6.0, target_i - meas_i))
        lim_lin = round(10 ** (min(-1.4, target_tp) / 20.0), 4)
        tmp_trim = out_wav.with_suffix(".trim.wav")
        subprocess.run([
            "ffmpeg", "-nostdin", "-hide_banner", "-y", "-i", str(out_wav),
            "-af", f"volume={delta:+.2f}dB,alimiter=limit={lim_lin}:attack=2:release=45:level=false",
            "-ar", str(SR), "-ac", "1", "-c:a", "pcm_s16le", str(tmp_trim)
        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        tmp_trim.replace(out_wav)
        meas_i, meas_tp = measure_lufs(out_wav)

    return (meas_i, meas_tp)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--voice", required=True)
    ap.add_argument("--cues", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--sfx-out", default=None)
    ap.add_argument("--duration", type=float, default=None)
    ap.add_argument("--sfx-vol", type=float, default=0.32, help="SFX 相对人声的混音增益（默认 0.32）")
    ap.add_argument("--target-i", type=float, default=-14.0, help="目标响度 LUFS（默认 -14.0）")
    ap.add_argument("--target-tp", type=float, default=-1.8, help="目标真峰值 dBTP（默认 -1.8）")
    ap.add_argument("--target-lra", type=float, default=11.0, help="目标响度范围 LRA（默认 11.0）")
    args = ap.parse_args()

    voice_p = Path(args.voice)
    cues_data = json.loads(Path(args.cues).read_text(encoding="utf-8-sig"))
    events = cues_data if isinstance(cues_data, list) else cues_data.get("events", [])
    dur = args.duration or probe_duration(voice_p)
    total_n = int(round(dur * SR))
    mix = [0.0] * total_n

    for idx, ev in enumerate(events):
        t0 = float(ev.get("t", 0.0))
        edur = float(ev.get("dur", 0.35))
        gain = float(ev.get("gain", 0.35))
        etype = str(ev.get("type", "metal_lock"))
        samples = synth_event(etype, edur, gain, seed=1000 + idx * 37)
        s0 = int(round(t0 * SR))
        for j, val in enumerate(samples):
            p = s0 + j
            if 0 <= p < total_n:
                mix[p] += val

    pcm = bytearray(total_n * 2)
    for i, v in enumerate(mix):
        v = math.tanh(v) * 0.92
        struct.pack_into("<h", pcm, i * 2, int(max(-32767, min(32767, v * 32767))))

    out_p = Path(args.out)
    out_p.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as td:
        tdir = Path(td)
        sfx_wav = Path(args.sfx_out) if args.sfx_out else tdir / "sfx_bus.wav"
        sfx_wav.parent.mkdir(parents=True, exist_ok=True)
        with wave.open(str(sfx_wav), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(SR)
            wf.writeframes(pcm)

        # 1. Exact two-pass normalize voice to -14.2 LUFS first so voice-to-SFX balance stays consistent
        v_norm = tdir / "v_norm.wav"
        two_pass_loudnorm(voice_p, v_norm, target_i=args.target_i - 0.2, target_tp=args.target_tp, target_lra=args.target_lra)

        # 2. Mix voice + SFX into pre-master bus with transparent transient peak control so two-pass linear loudnorm hits -14.0 LUFS exactly
        pre_mix = tdir / "pre_mix.wav"
        subprocess.run([
            "ffmpeg", "-nostdin", "-hide_banner", "-y",
            "-i", str(v_norm), "-i", str(sfx_wav),
            "-filter_complex",
            f"[1:a]volume={args.sfx_vol},alimiter=limit=0.55:attack=2:release=40:level=false[sfx];"
            f"[0:a][sfx]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.78:attack=2:release=45:level=false[out]",
            "-map", "[out]", "-ar", str(SR), "-ac", "1", "-c:a", "pcm_s16le", str(pre_mix)
        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        # 3. Exact two-pass final loudnorm to target (-14.0 LUFS / <= -1.8 dBTP)
        meas_i, meas_tp = two_pass_loudnorm(pre_mix, out_p, target_i=args.target_i, target_tp=args.target_tp, target_lra=args.target_lra)

    stat_str = f" | verified I={meas_i:.2f} LUFS, TP={meas_tp:.2f} dBTP" if (meas_i is not None and meas_tp is not None) else ""
    print(f"[mech-sfx] two-pass mixed {len(events)} cues -> {out_p} ({dur:.2f}s){stat_str}")


if __name__ == "__main__":
    main()
