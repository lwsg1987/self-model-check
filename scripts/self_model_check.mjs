#!/usr/bin/env node
/**
 * Local LLM fingerprint self-check (Node 22).
 *
 * Primary engine : dubias (lmfpd-sdk) — broad multi-family bank + sequence-shape anti-cheat + calibration.
 * Cross-check    : ModelTrace (vendor/modeltrace-core.mjs + modeltrace-bank.json) — 23 GPT/Claude models
 *                  with open-set rejection (Absolute-Dominance v6).
 *
 * Completely local scoring: no headless browser, no external web session, no CAPTCHA risk.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { generateChallenges, loadDetector, parseNumbers } from 'lmfpd-sdk';
import { analyzeGlobalOutputs as analyzeModelTrace } from './vendor/modeltrace-core.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const VENDOR_DIR = path.join(__dirname, 'vendor');
const MT_BANK_PATH = path.join(VENDOR_DIR, 'modeltrace-bank.json');
const MT_PROV_PATH = path.join(VENDOR_DIR, 'modeltrace-provenance.json');
const DEFAULT_TMP_ROOT = os.tmpdir();
const DEFAULT_CACHE_FILE = path.join(
  process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'),
  'lmfpd',
  'data.bin',
);

function beijingTimestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second} +08:00`;
}

function sessionSlug(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const rand = crypto.randomBytes(2).toString('hex');
  return `self-model-check-${map.year}${map.month}${map.day}-${map.hour}${map.minute}${map.second}-${rand}`;
}

function parseArgs(argv) {
  const cmd = argv[0];
  const flags = {};
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eq = token.indexOf('=');
    if (eq !== -1) {
      flags[token.slice(2, eq)] = token.slice(eq + 1);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { cmd, flags };
}

function normalizeModelId(id) {
  if (!id || typeof id !== 'string') return '';
  return id
    .trim()
    .toLowerCase()
    .replace(/-\d{8}$/, '')
    .replace(/(\d)\.(\d)/g, '$1-$2')
    .replace(/_/g, '-');
}

function inferFamilyFromId(id) {
  const lower = (id || '').toLowerCase();
  if (lower.startsWith('gpt-') || lower.startsWith('o1') || lower.startsWith('o3') || lower.startsWith('o4')) return 'gpt';
  if (lower.startsWith('claude-')) return 'claude';
  return 'other';
}

function loadModelTraceBank() {
  const bank = JSON.parse(fs.readFileSync(MT_BANK_PATH, 'utf8'));
  let provenance = null;
  if (fs.existsSync(MT_PROV_PATH)) {
    provenance = JSON.parse(fs.readFileSync(MT_PROV_PATH, 'utf8'));
  }
  return { bank, provenance };
}

function buildCrossCheck(dubiasRes, mtRes, mtError, mtBank) {
  const mtIdsNorm = new Set((mtBank.models || []).map((m) => normalizeModelId(m.id)));
  const dPred = dubiasRes.prediction || '';
  const dPredNorm = normalizeModelId(dPred);
  const dFamily = (dubiasRes.family_prediction || inferFamilyFromId(dPred)).toLowerCase();
  const inMtBank = mtIdsNorm.has(dPredNorm);
  const mtCoveredFamily = dFamily === 'gpt' || dFamily === 'claude';

  if (dubiasRes.decision === 'not_model') {
    return {
      agreement: 'not_model',
      dubias_in_modeltrace_bank: inMtBank,
      modeltrace_covers_dubias_family: mtCoveredFamily,
      summary_zh: '未通过 dubias 自然度检测（sequence-shape 判定不像大模型直出，常见于脚本随机生成、排序或打乱）；两引擎结果均不可信，请由当前模型直接重新作答。',
    };
  }

  if (dubiasRes.decision === 'unscorable') {
    return {
      agreement: 'unscorable',
      dubias_in_modeltrace_bank: inMtBank,
      modeltrace_covers_dubias_family: mtCoveredFamily,
      summary_zh: '有效样本不足或数字覆盖率未达标，无法完成归因。',
    };
  }

  if (mtError || !mtRes) {
    return {
      agreement: 'mt_error',
      dubias_in_modeltrace_bank: inMtBank,
      modeltrace_covers_dubias_family: mtCoveredFamily,
      summary_zh: `dubias 完成主评（${dPred}），但 ModelTrace 交叉核验失败：${mtError || '无结果'}。`,
    };
  }

  const mPred = mtRes.prediction || '';
  const mPredNorm = normalizeModelId(mPred);
  const mAccepted = mtRes.decision === 'accept' && Boolean(mtRes.accepted_model);
  const mFamily = (mtRes.family_prediction || inferFamilyFromId(mPred)).toLowerCase();

  if (!mtCoveredFamily) {
    const unknownPct = ((mtRes.unknown_probability || 0) * 100).toFixed(1);
    return {
      agreement: 'outside_mt_bank_expected',
      dubias_in_modeltrace_bank: false,
      modeltrace_covers_dubias_family: false,
      summary_zh: mAccepted
        ? `dubias 判为非 GPT/Claude 家族（${dPred}），但 ModelTrace 仍接受为 ${mtRes.accepted_model}（可能受提示词/库外碰撞影响），建议结合多轮复测确认。`
        : `dubias 判为 ${dPred}（非 GPT/Claude 家族）；ModelTrace 仅收录 23 个 GPT/Claude 模型，其拒判（未知来源概率 ${unknownPct}%）符合预期，侧面支持当前模型不在 GPT/Claude 已知库内。`,
    };
  }

  if (dPredNorm === mPredNorm && mAccepted) {
    return {
      agreement: 'in_mt_bank_agree',
      dubias_in_modeltrace_bank: inMtBank,
      modeltrace_covers_dubias_family: true,
      summary_zh: `双引擎高度一致：dubias 与 ModelTrace 均指向 ${dPred}，且 ModelTrace 通过开集显著优势检验。`,
    };
  }

  if (dPredNorm === mPredNorm && !mAccepted) {
    const unknownPct = ((mtRes.unknown_probability || 0) * 100).toFixed(1);
    return {
      agreement: 'in_mt_bank_agree_mt_rejected',
      dubias_in_modeltrace_bank: inMtBank,
      modeltrace_covers_dubias_family: true,
      summary_zh: `两引擎 Top 1 均指向 ${dPred}，但 ModelTrace 未通过开集拒判阈值（未知来源 ${unknownPct}%，原因：${mtRes.reject_reason_zh || mtRes.reject_reason}），提示可能为相近型号、库外新型号或受系统提示词干扰。`,
    };
  }

  if (!inMtBank && !mAccepted) {
    const unknownPct = ((mtRes.unknown_probability || 0) * 100).toFixed(1);
    return {
      agreement: 'mt_rejected_possible_ood',
      dubias_in_modeltrace_bank: false,
      modeltrace_covers_dubias_family: true,
      summary_zh: `dubias 首选 ${dPred} 未收录于 ModelTrace；ModelTrace 拒判（未知来源 ${unknownPct}%，首选 ${mPred}）属正常开集行为。`,
    };
  }

  if (dFamily === mFamily) {
    return {
      agreement: 'in_mt_bank_family_agree',
      dubias_in_modeltrace_bank: inMtBank,
      modeltrace_covers_dubias_family: true,
      summary_zh: `同家族但具体型号不一致：dubias 判为 ${dPred}，ModelTrace ${mAccepted ? `接受为 ${mtRes.accepted_model}` : `首选 ${mPred}（未通过拒判）`}；请确认上下文是否带强系统提示词，并建议复测。`,
    };
  }

  return {
    agreement: 'in_mt_bank_disagree',
    dubias_in_modeltrace_bank: inMtBank,
    modeltrace_covers_dubias_family: true,
    summary_zh: `双引擎跨家族分歧：dubias 判为 ${dPred}（${dFamily}），ModelTrace ${mAccepted ? `接受为 ${mtRes.accepted_model}` : `首选 ${mPred}（未通过拒判）`}；可能受系统提示词/上下文污染或属于库外新型号。`,
  };
}

function cmdFetch(flags) {
  const count = 3;
  const challenges = generateChallenges(count);
  const sessionDir = flags['session-dir']
    ? path.resolve(String(flags['session-dir']))
    : path.join(DEFAULT_TMP_ROOT, sessionSlug());
  fs.mkdirSync(sessionDir, { recursive: true });

  const session = {
    version: 2,
    engine: 'local-node22-dubias+modeltrace',
    created_at_bjt: beijingTimestamp(),
    created_at_iso: new Date().toISOString(),
    challenges,
  };
  fs.writeFileSync(path.join(sessionDir, 'session.json'), JSON.stringify(session, null, 2), 'utf8');

  console.log(`SESSION_DIR=${sessionDir}`);
  console.log(`CREATED_AT_BJT=${session.created_at_bjt}`);
  console.log(`CHALLENGE_COUNT=${challenges.length}`);
  console.log('');
  console.log('NOTE: 3 份回答必须由当前智能体大模型直接生成，严禁调用 Python/bash/随机数脚本/其他模型代答。');
  console.log('      建议按顺序只输出纯数字序列（空格或逗号分隔），不要附加解释、标题或代码块。');
  console.log('');
  challenges.forEach((ch, idx) => {
    console.log(`=== PROMPT ${idx + 1} (expected_count=${ch.expected_count}, id=${ch.id}) ===`);
    console.log(ch.prompt);
    console.log('');
  });
}

function readAnswers(flags, session) {
  const count = session.challenges.length;
  if (flags['answers-file']) {
    const raw = JSON.parse(fs.readFileSync(path.resolve(String(flags['answers-file'])), 'utf8'));
    const list = Array.isArray(raw) ? raw : raw.answers;
    if (!Array.isArray(list) || list.length === 0) {
      throw new Error(`Invalid answers-file format: expected JSON array of ${count} replies.`);
    }
    return list.slice(0, count).map((item) => (typeof item === 'string' ? item : String(item?.text ?? '')));
  }
  if (flags['answers-dir']) {
    const dir = path.resolve(String(flags['answers-dir']));
    return Array.from({ length: count }, (_, idx) => {
      const p = path.join(dir, `reply_${idx + 1}.txt`);
      if (!fs.existsSync(p)) {
        throw new Error(`Missing answer file: ${p}`);
      }
      return fs.readFileSync(p, 'utf8');
    });
  }
  const inline = Array.from({ length: count }, (_, idx) => flags[`answer-${idx + 1}`]);
  if (inline.some((v) => v !== undefined)) {
    return inline.map((v) => (typeof v === 'string' ? v : ''));
  }
  throw new Error('Provide answers via --answers-dir <dir>, --answers-file <json>, or --answer-1/--answer-2/--answer-3.');
}

async function cmdSubmit(flags) {
  if (!flags.session) {
    throw new Error('Missing required flag: --session <SESSION_DIR>');
  }
  const sessionDir = path.resolve(String(flags.session));
  const sessionPath = path.join(sessionDir, 'session.json');
  if (!fs.existsSync(sessionPath)) {
    throw new Error(`Session not found: ${sessionPath}`);
  }
  const session = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
  const answers = readAnswers(flags, session);
  const agentLabel = flags['agent-label'] ? String(flags['agent-label']) : 'current-agent';
  const operatingPoint = flags['operating-point'] ? String(flags['operating-point']) : 'default';

  const outputs = session.challenges.map((ch, idx) => ({
    text: answers[idx] || '',
    expected_count: ch.expected_count,
  }));

  const cachePath = flags.cache ? path.resolve(String(flags.cache)) : DEFAULT_CACHE_FILE;
  const detector = await loadDetector({ cache: cachePath });
  const dubiasRes = detector.analyze(outputs, { strict: false });

  const { bank: mtBank, provenance: mtProv } = loadModelTraceBank();
  let mtRes = null;
  let mtError = null;
  if (dubiasRes.decision !== 'not_model' && dubiasRes.decision !== 'unscorable') {
    try {
      mtRes = analyzeModelTrace(outputs, mtBank, { operating_point: operatingPoint });
    } catch (err) {
      mtError = err instanceof Error ? err.message : String(err);
    }
  } else {
    mtError = `skipped (${dubiasRes.decision})`;
  }

  const sampleStats = outputs.map((o, idx) => {
    const parsed = parseNumbers(o.text);
    const diag = dubiasRes.diagnostics?.find((d) => d.index === idx);
    return {
      index: idx + 1,
      challenge_id: session.challenges[idx].id,
      expected_count: o.expected_count,
      parsed_numbers: parsed.length,
      minimum_numbers: diag?.minimum_numbers ?? Math.max(80, Math.ceil(o.expected_count * 0.55)),
      accepted: diag?.accepted ?? parsed.length >= Math.max(80, Math.ceil(o.expected_count * 0.55)),
      out_of_range_count: diag?.raw_out_of_range_count ?? 0,
    };
  });

  const crossCheck = buildCrossCheck(dubiasRes, mtRes, mtError, mtBank);

  const summary = {
    checked_at_bjt: beijingTimestamp(),
    checked_at_iso: new Date().toISOString(),
    agent_label: agentLabel,
    engine: 'local-node22-dubias+modeltrace',
    session_dir: sessionDir,
    sample_stats: sampleStats,
    dubias: {
      bank_built_at: detector.builtAt,
      method: dubiasRes.method,
      decision: dubiasRes.decision,
      used_outputs: dubiasRes.used_outputs,
      prediction: dubiasRes.prediction,
      prediction_name: dubiasRes.prediction_name,
      family_prediction: dubiasRes.family_prediction,
      family_prediction_name: dubiasRes.family_prediction_name,
      probability: dubiasRes.probability,
      probability_status: dubiasRes.probability_status,
      probability_scope: dubiasRes.probability_scope,
      sequence: dubiasRes.sequence,
      evidence: dubiasRes.evidence,
      top_ranking: (dubiasRes.results || []).slice(0, 8).map((r, i) => ({
        rank: i + 1,
        model: r.model,
        family: r.family,
        score: Number(r.score?.toFixed(4)),
        probability: r.probability !== null && r.probability !== undefined ? Number((r.probability * 100).toFixed(2)) : null,
      })),
    },
    modeltrace: mtRes
      ? {
          bank_built_at: mtProv?.bankBuiltAt ?? null,
          bank_model_count: mtProv?.modelCount ?? mtBank.models?.length ?? null,
          operating_point: mtRes.operating_point,
          method: mtRes.method,
          decision: mtRes.decision,
          accepted_model: mtRes.accepted_model,
          prediction: mtRes.prediction,
          prediction_name: mtRes.prediction_name,
          probability_pct: Number(((mtRes.probability || 0) * 100).toFixed(2)),
          in_library_probability_pct: Number(((mtRes.in_library_probability || 0) * 100).toFixed(2)),
          unknown_probability_pct: Number(((mtRes.unknown_probability || 0) * 100).toFixed(2)),
          family_prediction: mtRes.family_prediction,
          family_probability_pct: Number(((mtRes.family_probability || 0) * 100).toFixed(2)),
          runner_up_candidate: mtRes.runner_up_candidate,
          runner_up_probability_pct:
            mtRes.runner_up_probability !== null && mtRes.runner_up_probability !== undefined
              ? Number((mtRes.runner_up_probability * 100).toFixed(2))
              : null,
          rival_dominance_ratio:
            mtRes.rival_dominance_ratio !== null && mtRes.rival_dominance_ratio !== undefined
              ? Number(mtRes.rival_dominance_ratio.toFixed(3))
              : null,
          unknown_dominance_ratio:
            mtRes.unknown_dominance_ratio !== null && mtRes.unknown_dominance_ratio !== undefined
              ? Number(mtRes.unknown_dominance_ratio.toFixed(3))
              : null,
          reject_reason: mtRes.reject_reason,
          reject_reason_zh: mtRes.reject_reason_zh,
          used_outputs: mtRes.used_outputs,
          top_ranking: (mtRes.results || []).slice(0, 5).map((r, i) => ({
            rank: i + 1,
            model: r.model,
            family: r.family,
            probability_pct: Number(((r.probability || 0) * 100).toFixed(2)),
            in_library_pct: Number(((r.in_library_probability || 0) * 100).toFixed(2)),
          })),
        }
      : {
          bank_built_at: mtProv?.bankBuiltAt ?? null,
          bank_model_count: mtProv?.modelCount ?? mtBank.models?.length ?? null,
          skipped_or_error: mtError,
        },
    cross_check: crossCheck,
  };

  fs.writeFileSync(path.join(sessionDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');

  if (flags.cleanup) {
    fs.rmSync(sessionDir, { recursive: true, force: true });
  }

  console.log(`检测时间：${summary.checked_at_bjt}`);
  console.log(`测试对象：${summary.agent_label}`);
  console.log(`样本统计：${sampleStats.map((s) => `#${s.index} ${s.parsed_numbers}/${s.expected_count}(${s.accepted ? 'OK' : 'FAIL'})`).join(' · ')}`);
  console.log(
    `主评 (dubias, bank ${detector.builtAt})：decision=${dubiasRes.decision}, top1=${dubiasRes.prediction || 'N/A'}, prob=${
      dubiasRes.probability !== null && dubiasRes.probability !== undefined ? `${(dubiasRes.probability * 100).toFixed(2)}%` : 'N/A'
    }, model_like=${dubiasRes.sequence?.model_like ?? 'N/A'}`,
  );
  if (mtRes) {
    console.log(
      `核验 (ModelTrace, ${mtBank.models?.length || 0} models)：decision=${mtRes.decision}, accepted=${mtRes.accepted_model || 'REJECT'}, top1=${mtRes.prediction} (${(
        (mtRes.probability || 0) * 100
      ).toFixed(2)}%), unknown=${((mtRes.unknown_probability || 0) * 100).toFixed(2)}%`,
    );
  } else {
    console.log(`核验 (ModelTrace)：${mtError}`);
  }
  console.log(`交叉结论：${crossCheck.summary_zh}`);
  console.log('');
  console.log('=== SUMMARY_JSON ===');
  console.log(JSON.stringify(summary, null, 2));
}

async function cmdStatus(flags) {
  const cachePath = flags.cache ? path.resolve(String(flags.cache)) : DEFAULT_CACHE_FILE;
  const cacheExists = fs.existsSync(cachePath);
  const cacheStat = cacheExists ? fs.statSync(cachePath) : null;
  const { bank: mtBank, provenance: mtProv } = loadModelTraceBank();
  let builtAt = null;
  if (cacheExists) {
    const det = await loadDetector({ cache: cachePath });
    builtAt = det.builtAt;
  }
  console.log(
    JSON.stringify(
      {
        node_version: process.version,
        dubias_cache_path: cachePath,
        dubias_cache_exists: cacheExists,
        dubias_cache_bytes: cacheStat ? cacheStat.size : 0,
        dubias_cache_mtime_bjt: cacheStat ? beijingTimestamp(cacheStat.mtime) : null,
        dubias_bank_built_at: builtAt,
        modeltrace_bank_path: MT_BANK_PATH,
        modeltrace_bank_built_at: mtProv?.bankBuiltAt ?? null,
        modeltrace_model_count: mtProv?.modelCount ?? mtBank.models?.length ?? null,
      },
      null,
      2,
    ),
  );
}

function cmdCancel(flags) {
  if (!flags.session) {
    throw new Error('Missing required flag: --session <SESSION_DIR>');
  }
  const sessionDir = path.resolve(String(flags.session));
  if (flags.cleanup && fs.existsSync(sessionDir)) {
    fs.rmSync(sessionDir, { recursive: true, force: true });
    console.log(`CLEANED=${sessionDir}`);
  } else {
    console.log(`NO_ACTION=${sessionDir}`);
  }
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  if (cmd === 'fetch' || cmd === 'prepare') {
    cmdFetch(flags);
  } else if (cmd === 'submit' || cmd === 'score') {
    await cmdSubmit(flags);
  } else if (cmd === 'status') {
    await cmdStatus(flags);
  } else if (cmd === 'cancel') {
    cmdCancel(flags);
  } else {
    console.error('Usage: self_model_check.mjs <fetch|submit|status|cancel> [options]');
    process.exitCode = 1;
    return;
  }
  // Ensure background cache-refresh timer from lmfpd-sdk never delays exit.
  process.exit(0);
}

main().catch((err) => {
  console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
