/**
 * Public AI surface for the diagrammer.
 *
 * `import { useAI } from './ai'` gives the UI a subscribable store with the
 * loader status, progress and every action. Importing this module loads no
 * model and touches no GPU — the app boots exactly as fast with it as without.
 */
import { create } from 'zustand';
import type { Doc, ID, Suggestion } from '../engine/types';
import { useEditor } from '../engine/store';
import { adoptElements } from '../engine/ids';

import * as embeddings from './embeddings';
import * as suggest from './suggest';
import * as llm from './llm';

// ───────────────────────────────────────────────── re-exports
export {
  MODELS as EMBED_MODELS,
  DEFAULT_MODEL_ID as DEFAULT_EMBED_MODEL_ID,
  loadEmbedder,
  embed,
  embedOne,
  cosine,
  isReady as isEmbedderReady,
  status as embedStatus,
  onStatus as onEmbedStatus,
  setModel as setEmbedModel,
  currentModel as currentEmbedModel,
  cachedVector,
  clearCache as clearEmbedCache,
  hasWebGPU,
  dispose as disposeEmbedder,
} from './embeddings';
export type { EmbedModelDef, EmbedStatus, EmbedState, EmbedDevice, EmbedProgress } from './embeddings';

export {
  suggestConnections,
  inferShape,
  inferShapeAsync,
  findIssues,
  semanticSearch,
  semanticSearchSync,
  suggestLayout,
  planLayout,
  analyse,
  similarity,
  lexicalSimilarity,
  graphOf,
  warmup as warmEmbeddingsForDoc,
  TUNING,
} from './suggest';
export type { SearchHit, LayoutPlan, Graph } from './suggest';

export {
  LLM_MODELS,
  DEFAULT_LLM_MODEL_ID,
  loadLLM,
  unloadLLM,
  setLLMModel,
  currentLLMModel,
  llmStatus,
  isLLMReady,
  onLLMStatus,
  webgpuAvailable,
  generateDiagram,
  rewriteLabels,
  critique,
  extractJson,
  fragmentFromCompact,
  toCompactDiagram,
} from './llm';
export type {
  AIError,
  AIErrorCode,
  Result,
  LLMModelDef,
  LLMStatus,
  LLMState,
  DocFragment,
  CompactDiagram,
  CompactNode,
  CompactEdge,
  GenerateOptions,
  ChatOpts,
} from './llm';

// ───────────────────────────────────────── copilot (ops, plans, critique)
export {
  OP_NAMES, OPS_SCHEMA_PROMPT, validatePlan, applyPlan, applyPlanTo, planDiff,
  summarizePlan, freeSpot, issueLines,
} from './ops.ts';
export type { Op, OpName, PlanValidation, PlanIssue, ApplyResult, PlanDiff } from './ops.ts';

export { parseOutline, layoutOutline, outlineToOps, outlineOps } from './outline.ts';
export type { OutlineGraph, OutlineNode, OutlineEdge, OutlineOptions } from './outline.ts';

export { critiqueDoc, critiqueSummary, mergeDuplicateOps, allFixOps, TERM_CLUSTERS } from './critique.ts';
export type { Finding, Severity, CritiqueOptions } from './critique.ts';

export { findByMeaning, smartConnect, duplicatePairs, semanticGroups, relate, cos } from './semantic.ts';
export type { MeaningHit, ConnectCandidate, DuplicatePair, GroupProposal, VectorLookup } from './semantic.ts';

export { labelOps, LABEL_ACTIONS, MODEL_LABEL_ACTIONS, terminologyOps, overflows } from './labels.ts';
export type { LabelAction } from './labels.ts';

export { planEdit, deterministicPlan, fullCritique, modelCritique, docDigest, laneOps, SYSTEM_PLAN } from './copilot.ts';
export type { ChatFn, ChatResult, PlanRequest, PlanOutcome } from './copilot.ts';

// ───────────────────────────────────────── model providers
export {
  PROVIDERS, PROVIDER_IDS, DEFAULT_SETTINGS, OLLAMA_CANDIDATE_URLS, OLLAMA_DEFAULT_URL,
  CAPABILITIES, OPS_JSON_SCHEMA, providerDef, coerceSettings, loadSettings, saveSettings,
  normaliseBaseUrl, parseTags, parseVersion, compareVersions, supportsStructuredOutput,
  ollamaChatBody, openAiChatBody, parseNdjson, ollamaEvent, parseSse, openAiEvent,
  ollamaReplyText, openAiReplyText, classifyConnection, corsHelp, offlineHelp,
  mixedContentHelp, detectPlatform, formatBytes, modelLabel,
  CLOUD_PRESETS, CLOUD_PROVIDER_IDS, isCloudProvider, cloudPreset, cloudAccount, coerceCloud,
  emptyCloudAccounts, maskKey, cloudProblem,
  openAiTokenParam, openAiSupportsTemperature,
  anthropicHeaders, anthropicChatBody, anthropicReply, anthropicEvent, parseAnthropicSse,
  parseAnthropicModels, ANTHROPIC_VERSION, ANTHROPIC_JSON_PREFILL,
  geminiHeaders, geminiChatBody, geminiReply, geminiEvent, parseGeminiSse, parseGeminiModels,
  geminiModelId, geminiStopProblem,
} from './providers.ts';
export type {
  ProviderId, ProviderDef, ProviderSettings, OllamaModel, StreamEvent, ConnectionCode,
  ConnectionProblem, Platform, Capability, ChatPayloadOpts,
  CloudProviderId, CloudPreset, CloudAccount, WireFormat,
} from './providers.ts';
export { detectOllama, probeOllamaAt, ollamaChat, reachableNoCors } from './ollama.ts';
export type { OllamaProbe, TransportResult, ChatStreamOpts } from './ollama.ts';
export { probeOpenAi, openAiChat, apiBase } from './openaiCompat.ts';
export { probeAnthropic, anthropicChat, anthropicBase } from './anthropic.ts';
export type { CloudProbe } from './anthropic.ts';
export { probeGemini, geminiChat, geminiBase } from './gemini.ts';
export { useProviders, providerChat, providerReady, providerSummary, cloudChat, cloudProbe } from './providerStore.ts';
export type { ProviderStoreState, ConnState, TestResult } from './providerStore.ts';

export { nodeActions } from './nodeActions.ts';
export type { NodeAction } from './nodeActions.ts';

export { useCopilot, applyOpsNow, maybeChat, maybeVectors, copilotCapabilities } from './copilotStore.ts';
export type { Proposal, CopilotState } from './copilotStore.ts';

export { ruleInferShape, ruleShape, isQuestionLike, NON_FLOW, TERMINAL } from './shapeRules.ts';
export {
  lexicalSimilarity as lexicalSimilarityPure, toTitleCase, toSentenceCase, caseStyleOf,
  contrastRatio, readableTextColor, shortenLabel,
} from './text.ts';
export { messyDoc as messySampleDoc, tidyDoc as tidySampleDoc } from './fixtures.ts';
export { initAIFeatures, openCommandBar } from './init.ts';

// ───────────────────────────────────────────────── store
export interface AIStoreState {
  embed: embeddings.EmbedStatus;
  llm: llm.LLMStatus;

  /** connection suggestions for the focused node */
  connections: Suggestion[];
  /** structural lint */
  issues: Suggestion[];
  /** layered layout proposal, if worthwhile */
  layout: Suggestion | null;
  /** last semantic search result */
  hits: suggest.SearchHit[];
  /** last LLM critique */
  findings: string[];
  /** last error surfaced to the user (never thrown) */
  error: string | null;
  /** an async action is in flight */
  busy: boolean;

  // embedder
  loadEmbedder(): Promise<boolean>;
  setEmbedModel(id: string): void;
  warm(doc: Doc): Promise<void>;

  // non-generative
  analyse(doc: Doc, focusNode?: ID): Promise<void>;
  search(doc: Doc, query: string): Promise<suggest.SearchHit[]>;
  clearSuggestions(): void;

  // generative
  loadLLM(): Promise<boolean>;
  unloadLLM(): Promise<void>;
  setLLMModel(id: string): void;
  generate(prompt: string, opts?: llm.GenerateOptions): Promise<llm.DocFragment | null>;
  /** generate and insert in one step; returns the new node ids */
  generateInto(prompt: string, opts?: llm.GenerateOptions): Promise<ID[]>;
  insertFragment(frag: llm.DocFragment, label?: string): ID[];
  rewrite(doc: Doc, instruction: string): Promise<Record<ID, string>>;
  applyRewrite(map: Record<ID, string>): void;
  critique(doc: Doc): Promise<string[]>;

  dismiss(id: string): void;
  reset(): void;
}

export const useAI = create<AIStoreState>((set, get) => {
  // status mirroring — the module-level loaders push into the store
  embeddings.onStatus((s) => set({ embed: s }));
  llm.onLLMStatus((s) => set({ llm: s }));

  const withBusy = async <T,>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    set({ busy: true, error: null });
    try {
      return await fn();
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return fallback;
    } finally {
      set({ busy: false });
    }
  };

  const fromResult = <T,>(r: llm.Result<T>, fallback: T): T => {
    if (r.ok) return r.value;
    set({ error: `${r.error.code}: ${r.error.message}` });
    return fallback;
  };

  return {
    embed: embeddings.status(),
    llm: llm.llmStatus(),
    connections: [],
    issues: [],
    layout: null,
    hits: [],
    findings: [],
    error: null,
    busy: false,

    loadEmbedder: () =>
      withBusy(async () => {
        const ok = await embeddings.loadEmbedder();
        if (!ok) set({ error: embeddings.status().error ?? 'The embedding model could not be loaded.' });
        return ok;
      }, false),

    setEmbedModel(id) {
      embeddings.setModel(id);
      set({ embed: embeddings.status(), error: null });
    },

    warm: (doc) =>
      withBusy(async () => {
        await suggest.warmup(doc);
      }, undefined),

    analyse: (doc, focusNode) =>
      withBusy(async () => {
        set({
          connections: focusNode ? suggest.suggestConnections(doc, focusNode) : [],
          issues: suggest.findIssues(doc),
          layout: suggest.suggestLayout(doc),
        });
      }, undefined),

    search: (doc, query) =>
      withBusy(async () => {
        const hits = await suggest.semanticSearch(doc, query);
        set({ hits });
        return hits;
      }, []),

    clearSuggestions() {
      set({ connections: [], issues: [], layout: null, hits: [], findings: [] });
    },

    loadLLM: () =>
      withBusy(async () => {
        const r = await llm.loadLLM();
        return fromResult(r, false) !== false;
      }, false),

    async unloadLLM() {
      await llm.unloadLLM();
      set({ llm: llm.llmStatus() });
    },

    setLLMModel(id) {
      llm.setLLMModel(id);
      set({ llm: llm.llmStatus(), error: null });
    },

    generate: (prompt, opts) =>
      withBusy(async () => fromResult(await llm.generateDiagram(prompt, opts), null), null),

    generateInto: (prompt, opts) =>
      withBusy(async () => {
        const frag = fromResult(await llm.generateDiagram(prompt, opts), null);
        return frag ? get().insertFragment(frag, 'AI diagram') : [];
      }, []),

    insertFragment(frag, label = 'Insert AI nodes') {
      if (!frag.nodes.length) return [];
      // the fragment numbers its own shapes; rename them into the document as
      // it is now (it may have changed while the model was thinking)
      const block = adoptElements(useEditor.getState().doc, frag.nodes, frag.edges);
      useEditor.getState().mutate(label, (d) => {
        const wasEmpty = !Object.keys(d.nodes).length;
        if (frag.title && wasEmpty) d.title = frag.title;
        for (const n of block.nodes) {
          d.nodes[n.id] = n;
          d.order.push(n.id);
        }
        for (const e of block.edges) d.edges[e.id] = e;
      });
      const ids = block.nodes.map((n) => n.id);
      useEditor.getState().select({ nodes: ids, edges: [] });
      return ids;
    },

    rewrite: (doc, instruction) =>
      withBusy(async () => fromResult(await llm.rewriteLabels(doc, instruction), {}), {}),

    applyRewrite(map) {
      const entries = Object.entries(map);
      if (!entries.length) return;
      useEditor.getState().mutate('AI relabel', (d) => {
        for (const [id, text] of entries) {
          const n = d.nodes[id];
          if (n && !n.locked) n.text = text;
        }
      });
    },

    critique: (doc) =>
      withBusy(async () => {
        const findings = fromResult(await llm.critique(doc), []);
        set({ findings });
        return findings;
      }, []),

    dismiss(id) {
      set((s) => ({
        connections: s.connections.filter((x) => x.id !== id),
        issues: s.issues.filter((x) => x.id !== id),
        layout: s.layout && s.layout.id === id ? null : s.layout,
      }));
    },

    reset() {
      set({
        connections: [],
        issues: [],
        layout: null,
        hits: [],
        findings: [],
        error: null,
        busy: false,
        embed: embeddings.status(),
        llm: llm.llmStatus(),
      });
    },
  };
});
