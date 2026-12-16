export type { AdapterDeps, Logger } from "./common.js";
export type { BugDraft, BugMatch, BugSearch, BugTracker } from "./bug-tracker.js";
export type {
  ChangeLocator,
  ChangeRef,
  ChangeRequest,
  ChangeTarget,
  CodeHost,
  CommitStatus,
  ReviewComment,
} from "./code-host.js";
export type { EnvProvider, EnvironmentHandle, EnvironmentHealth } from "./env-provider.js";
export type { EvidenceEntry, EvidenceStore } from "./evidence-store.js";
export type {
  DocumentSource,
  Embedder,
  KnowledgeChunk,
  KnowledgeFile,
  KnowledgeHit,
  KnowledgeQuery,
  RemoteDocument,
  StoredChunk,
  VectorStore,
} from "./knowledge-store.js";
export type { CapturedMessage, CaseMessages, MessageCapture, MessageInbox } from "./message-capture.js";
export type { ModelCapabilities, ModelProvider, ResolvedModelHandle } from "./model-provider.js";
export type { PublishAttachment, PublishInput, PublishResult, Publisher } from "./publisher.js";
export type {
  AssertionRecord,
  AttemptExecutor,
  AttemptProgress,
  AttemptRecord,
  NetworkProblemRecord,
  AttemptRequest,
  BrowserCookie,
  BrowserState,
  CredentialLookup,
  CaseAttempt,
  CaseRunResult,
  EvidenceItem,
  ImageComparison,
  ManualAnswer,
  ManualPrompter,
  ManualStepRequest,
  PausedStep,
  ScreenBox,
  ScreenMark,
  StepPause,
  UiElementFact,
  UiScreen,
  VisualCheck,
} from "./runner.js";
export type { SecretProvider } from "./secret-provider.js";
export type { TestCaseSource } from "./test-case-source.js";
export type { DevelopmentLink, ReleaseQuery, ReleaseTicket, Ticket, TicketSource } from "./ticket-source.js";
export type { TicketComment, TicketTransition, TicketWorkflow } from "./ticket-workflow.js";
export type { ArchivedObject, EvidenceArchive, RetentionMode } from "./evidence-archive.js";
export type { AttachmentStore, StoredAttachment } from "./attachment-store.js";
export type { TestDataProvider, TestDataRecord } from "./test-data.js";
export type { Notification, NotificationEvent, Notifier } from "./notifier.js";
