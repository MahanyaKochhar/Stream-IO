"use client";

import Link from "next/link";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { useStream } from "@langchain/react";
import { type AIMessage, isAIMessage, isToolMessage } from "@langchain/core/messages";
import type { Message as StoredMessage } from "@langchain/langgraph-sdk";
import { ArrowUp, Check, CircleAlert, FileText, LoaderCircle, Paperclip, Pause, Plus, Wrench } from "lucide-react";
import type { FileUIPart } from "ai";

import {
  Attachment,
  AttachmentPreview,
  AttachmentRemove,
  Attachments,
} from "@/components/ai-elements/attachments";
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import {
  Message,
  MessageContent,
  MessageResponse,
} from "@/components/ai-elements/message";
import { Reasoning } from "@/components/ai-elements/reasoning";
import {
  PromptInput,
  PromptInputBody,
  PromptInputButton,
  PromptInputFooter,
  PromptInputHeader,
  type PromptInputMessage,
  PromptInputProvider,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  usePromptInputController,
  usePromptInputAttachments,
} from "@/components/ai-elements/prompt-input";
import { Suggestion, Suggestions } from "@/components/ai-elements/suggestion";
import {
  automaticReferralUI,
  presentationMessages,
} from "@/lib/referral-presentation";
import { useReferralOutputs } from "@/components/referral-output";
import { ReferralUIMessage } from "@/components/referral-ui";
import { isReferralOutputPath, referralAssistantText, type ReferralOutput } from "@/lib/referral-files";
import {
  respondToReview,
  useReferralLive,
  type ReferralStream,
} from "@/lib/use-referral-state";
import {
  AGENT_SERVER_URL,
  ASSISTANT_ID,
  referralMessage,
  type ReferralState,
  type ReviewInterrupt,
  type ReviewDraft,
  type ReviewChatTurn,
} from "@/lib/referrals";

type ReferralChatProps = { onReferralChange: () => void };
type ChatSessionProps = ReferralChatProps & {
  threadId: string | null;
  onReset: (threadId: string | null) => void;
};
type ConversationProps = {
  stream: ReferralStream;
  embedded?: boolean;
  onNewChat?: () => void;
  outputs?: ReferralOutput[];
  onOpenOutput?: (path: string) => void;
  reviewDraft?: ReviewDraft;
};
type UploadPhase = "uploading" | "sending" | null;

const INTAKE_REQUEST = "Process the attached pdf for patient intake";

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function getDisplayError(localError: string | null, runError: unknown) {
  if (localError) return localError;
  if (!runError) return null;
  return getErrorMessage(runError, "The agent run could not be completed.");
}

async function uploadFile(part: FileUIPart, threadId: string) {
  const blob = await fetch(part.url).then((response) => response.blob());
  const response = await fetch(`/api/referrals/${threadId}/pdf`, {
    method: "PUT",
    headers: { "Content-Type": part.mediaType },
    body: blob,
  });
  const result = (await response.json().catch(() => ({}))) as {
    path?: string;
    error?: string;
  };
  if (!response.ok || !result.path) {
    throw new Error(result.error ?? "Upload failed.");
  }
  return { path: result.path, filename: part.filename ?? "referral.pdf" };
}

function PendingFile({
  file,
  onRemove,
  phase,
}: {
  file: FileUIPart & { id: string };
  onRemove: () => void;
  phase: UploadPhase;
}) {
  const [size, setSize] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    void fetch(file.url)
      .then((response) => response.blob())
      .then((blob) => {
        if (active) setSize(blob.size);
      });
    return () => {
      active = false;
    };
  }, [file.url]);

  return (
    <Attachment
      className="overflow-hidden rounded-xl border-slate-200 bg-white p-2.5 shadow-sm hover:bg-white"
      data={file}
      onRemove={onRemove}
    >
      <AttachmentPreview
        className="size-10 rounded-lg bg-rose-50 text-stream-coral"
        fallbackIcon={<FileText className="size-5" />}
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-semibold text-slate-800">
          {file.filename ?? "referral.pdf"}
        </p>
        <p className="mt-0.5 text-[11px] text-slate-400">
          {phase === "uploading"
            ? "Uploading…"
            : phase === "sending"
              ? "Sending…"
              : `${size ? formatFileSize(size) : "PDF"} · PDF`}
        </p>
      </div>
      {phase ? (
        <LoaderCircle className="size-4 shrink-0 animate-spin text-stream-blue" />
      ) : (
        <AttachmentRemove className="size-7" />
      )}
    </Attachment>
  );
}

function PendingAttachments({ phase }: { phase: UploadPhase }) {
  const attachments = usePromptInputAttachments();
  if (!attachments.files.length) return null;

  return (
    <PromptInputHeader>
      <Attachments className="w-full" variant="list">
        {attachments.files.map((file) => (
          <PendingFile
            file={file}
            key={file.id}
            onRemove={() => attachments.remove(file.id)}
            phase={phase}
          />
        ))}
      </Attachments>
    </PromptInputHeader>
  );
}

function IntakeSuggestion({
  disabled,
  hasPacket,
}: {
  disabled: boolean;
  hasPacket: boolean;
}) {
  const { attachments, textInput } = usePromptInputController();

  function prepareIntake() {
    textInput.setInput(INTAKE_REQUEST);
    if (!hasPacket && !attachments.files.length) {
      attachments.openFileDialog();
    }
  }

  return (
    <Suggestions className="mt-3 flex-col items-stretch gap-1">
      <Suggestion
        className="h-auto w-full justify-start gap-3 rounded-xl border-transparent bg-transparent px-2 py-2 text-left shadow-none hover:border-transparent hover:bg-slate-50"
        disabled={disabled}
        onClick={prepareIntake}
        suggestion="Start a referral intake"
      >
        <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-stream-mist text-stream-teal">
          <Paperclip className="size-3.5" />
        </span>
        <span className="min-w-0 text-xs font-semibold text-slate-700">
          Start a referral intake
        </span>
      </Suggestion>
    </Suggestions>
  );
}

function AddFileButton({ disabled }: { disabled: boolean }) {
  const attachments = usePromptInputAttachments();
  return (
    <PromptInputButton
      aria-label="Attach PDF"
      disabled={disabled}
      onClick={attachments.openFileDialog}
      type="button"
    >
      <Paperclip className="size-4" />
    </PromptInputButton>
  );
}

function ReferralChatPanel({
  stream,
  embedded = false,
  onNewChat,
  outputs = [],
  onOpenOutput,
  reviewDraft,
}: ConversationProps) {
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadPhase, setUploadPhase] = useState<UploadPhase>(null);

  const { state, progress } = useReferralLive(stream);
  const hasPacket = Boolean(state.pdf_path);
  const interrupt = stream.interrupt?.value;
  const reviewPending = Boolean(interrupt) && state.outcome !== "needs_information";
  const canChatDuringReview = embedded && reviewPending && interrupt?.type === "clinical_review";
  const uiMessages = automaticReferralUI(state, interrupt, progress);
  const savedMessages = (stream.values.messages ?? []) as StoredMessage[];
  const pendingThread = useRef<string | null>(null);
  const presentations = presentationMessages(savedMessages);
  const displayError = getDisplayError(uploadError ?? interrupt?.error ?? null, stream.error);

  async function submitMessage(text: string) {
    if (!text) return;
    try {
      if (canChatDuringReview) {
        await respondToReview(stream, { type: "chat", text, ...reviewDraft });
        return;
      }
      await stream.submit({
        messages: [referralMessage(
          text,
          hasPacket && !stream.messages.length ? state : undefined,
        )],
      });
    } catch (error) {
      setUploadError(
        getErrorMessage(error, "Message could not be sent. Please try again."),
      );
      throw error;
    }
  }

  async function submitPdf(part: FileUIPart, text: string) {
    if (hasPacket) {
      const error = new Error(
        "This chat already has a PDF. Choose New chat to attach another.",
      );
      setUploadError(error.message);
      throw error;
    }
    setUploadPhase("uploading");
    try {
      const threadId = stream.threadId ?? pendingThread.current ??
        (await stream.client.threads.create()).thread_id;
      pendingThread.current = threadId;
      const uploaded = await uploadFile(part, threadId);
      await stream.client.threads.update(threadId, { metadata: { has_referral: true } });
      setUploadPhase("sending");
      await stream.submit(
        {
          messages: [
            referralMessage(text, {
              pdf_path: uploaded.path,
              pdf_name: uploaded.filename,
            }),
          ],
        },
        { threadId },
      );
      pendingThread.current = null;
    } catch (error) {
      setUploadError(getErrorMessage(error, "Upload failed."));
      throw error;
    } finally {
      setUploadPhase(null);
    }
  }

  async function handleSubmit(message: PromptInputMessage) {
    setUploadError(null);
    const text = message.text.trim();
    const [part] = message.files;
    return part ? submitPdf(part, text) : submitMessage(text);
  }

  async function respond(response: unknown) {
    setUploadError(null);
    await respondToReview(stream, response);
  }

  const isWorking = Boolean(uploadPhase) || stream.isLoading;
  const inputDisabled = isWorking || stream.isThreadLoading || (reviewPending && !canChatDuringReview);
  const composerHint = reviewPending
    ? canChatDuringReview ? "Ask questions or record a decision" : "Complete review to continue"
    : hasPacket
      ? null
      : "PDF · up to 15 MB";
  const submitStatus = isWorking ? "streaming" : "ready";
  const lastMessage = stream.messages.at(-1);
  const lastHumanIndex = stream.messages.findLastIndex((message) => message.type === "human");
  const callsByTurn = new Map<number, NonNullable<AIMessage["tool_calls"]>>();
  let firstToolMessage: number | undefined;
  for (const [index, message] of stream.messages.entries()) {
    if (message.type === "human") firstToolMessage = undefined;
    if (!isAIMessage(message) || !message.tool_calls?.length) continue;
    firstToolMessage ??= index;
    const calls = callsByTurn.get(firstToolMessage) ?? [];
    calls.push(...message.tool_calls);
    callsByTurn.set(firstToolMessage, calls);
  }
  const resultsByCall = new Map(stream.messages.filter(isToolMessage).map(
    (message) => [message.tool_call_id, message],
  ));
  const outputsByReply = new Map<number, ReferralOutput[]>();
  let replyIndex: number | undefined;
  let generated = false;
  let edited = new Set<string>();

  function attachOutputs() {
    if (replyIndex === undefined || (replyIndex > lastHumanIndex && isWorking)) return;
    const files = generated ? outputs : outputs.filter(({ path }) => edited.has(path));
    if (files.length) outputsByReply.set(replyIndex, files);
  }

  for (const [index, message] of stream.messages.entries()) {
    if (message.type === "human") {
      attachOutputs();
      replyIndex = undefined;
      generated = false;
      edited = new Set();
    }
    if (!isAIMessage(message)) continue;
    replyIndex = index;
    for (const call of message.tool_calls ?? []) {
      const result = resultsByCall.get(call.id ?? "");
      if (!result || result.status === "error") continue;
      const { command, file_path: filePath } = call.args;
      if (call.name === "execute" && typeof command === "string" &&
          /-m\s+referral_intake\.fhir\s+generate\b/.test(command)) {
        generated = true;
      }
      if ((call.name === "write_file" || call.name === "edit_file") &&
          typeof filePath === "string") {
        const relative = filePath.replace(/^\//, "");
        if (isReferralOutputPath(relative)) edited.add(relative);
      }
    }
  }
  attachOutputs();

  const hasActiveToolCall = [...callsByTurn].some(([index, calls]) =>
    index > lastHumanIndex && calls.some((call) =>
      !resultsByCall.has(call.id ?? "") &&
      !stream.toolCalls.some((tool) => tool.callId === call.id &&
        (tool.status === "finished" || tool.status === "error")),
    ),
  );
  const lastAssistantText = lastMessage?.type === "ai"
    ? typeof lastMessage.content === "string"
      ? lastMessage.content
      : lastMessage.content.map((part) =>
          part.type === "text" && typeof part.text === "string" ? part.text : "",
        ).join("")
    : "";
  const streamingMessageId = isWorking && lastAssistantText.trim()
    ? lastMessage?.id
    : undefined;
  const hasConversation = Boolean(
    state.pdf_path ||
    stream.messages.length ||
    displayError,
  );

  const intakeMessage = stream.messages.find(
    (message) => isAIMessage(message) &&
      message.tool_calls?.some((call) => call.name === "referral_intake"),
  );
  const intakeRunning = !state.outcome || state.outcome === "processing";
  const showReferralUI = reviewPending ||
    (isWorking && Boolean(intakeMessage) && intakeRunning);
  const referralUI = showReferralUI
    ? uiMessages.map((message) => (
        <ReferralUIMessage
          canRespond={reviewPending}
          isLoading={stream.isLoading && intakeRunning}
          key={message.id}
          message={message}
          respond={respond}
          reviewHref={
            stream.threadId
              ? `/referrals/${stream.threadId}#clinical-findings`
              : undefined
          }
        />
      ))
    : [];
  const attachmentMessage = [...stream.messages].reverse().find((message) => {
    if (message.type !== "human") return false;
    const saved = savedMessages.find((item) => item.id === message.id);
    if (saved?.additional_kwargs?.referral || message.additional_kwargs?.referral) {
      return true;
    }
    const content = typeof message.content === "string"
      ? message.content
      : message.content.map((part) =>
          part.type === "text" && typeof part.text === "string" ? part.text : "",
        ).join("");
    return content.includes("Attached PDF:");
  });
  const referralUIMessageId = intakeMessage?.id ?? attachmentMessage?.id;
  const completedReviewChat = [...savedMessages].reverse().find((message) =>
    message.type === "tool" && message.name === "referral_intake" &&
    Array.isArray((message.artifact as { review_chat?: ReviewChatTurn[] } | undefined)?.review_chat),
  );
  const reviewChat = interrupt?.review_chat ??
    (completedReviewChat?.type === "tool"
      ? (completedReviewChat.artifact as { review_chat: ReviewChatTurn[] }).review_chat
      : []);
  const reviewConversation = reviewChat.map((turn, index) => (
    <Message key={index} from={turn.role === "human" ? "user" : "assistant"}>
      <p className="text-[11px] font-medium text-slate-400">
        {turn.role === "human" ? "You" : "Stream"}
      </p>
      <MessageContent>
        <MessageResponse>{turn.text}</MessageResponse>
      </MessageContent>
    </Message>
  ));

  const composer = (
    <>
      <PromptInput
        accept="application/pdf"
        className="[&_[data-slot=input-group]]:rounded-2xl [&_[data-slot=input-group]]:border-slate-200 [&_[data-slot=input-group]]:bg-white [&_[data-slot=input-group]]:shadow-sm"
        maxFileSize={15 * 1024 * 1024}
        maxFiles={1}
        multiple={false}
        onError={(error) => setUploadError(error.message)}
        onSubmit={handleSubmit}
      >
        <PendingAttachments phase={uploadPhase} />
        <PromptInputBody>
          <PromptInputTextarea
            className="min-h-11 py-3"
            disabled={inputDisabled}
            placeholder="Ask Stream"
          />
        </PromptInputBody>
        <PromptInputFooter>
          <PromptInputTools>
            {!hasPacket && <AddFileButton disabled={inputDisabled} />}
            {composerHint && (
              <span className="hidden text-[11px] text-slate-400 sm:inline">
                {composerHint}
              </span>
            )}
          </PromptInputTools>
          <PromptInputSubmit
            className="size-8 rounded-full bg-stream-blue text-white hover:bg-stream-teal disabled:bg-slate-200 disabled:text-slate-400"
            disabled={Boolean(uploadPhase) || stream.isThreadLoading || (reviewPending && !canChatDuringReview)}
            onStop={() => void stream.stop()}
            status={submitStatus}
          >
            {!isWorking ? (
              <ArrowUp className="size-4" />
            ) : undefined}
          </PromptInputSubmit>
        </PromptInputFooter>
      </PromptInput>
      {!intakeMessage && !state.outcome && (
        <IntakeSuggestion disabled={inputDisabled} hasPacket={hasPacket} />
      )}
    </>
  );

  return (
    <aside
      aria-label={embedded ? "Referral conversation" : "Referral intake chat"}
      className={
        embedded
          ? "flex h-[440px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white"
          : "mx-auto flex w-full max-w-[600px] min-h-[610px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_18px_60px_-35px_rgba(16,39,72,0.28)] lg:sticky lg:top-6 lg:h-[calc(100vh-7rem)]"
      }
    >
      {hasConversation && (
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
          <span className="text-sm font-semibold text-stream-navy">Stream</span>
          {onNewChat && (
            <button
              className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-stream-blue hover:bg-stream-blue/10 disabled:opacity-50"
              disabled={isWorking}
              onClick={onNewChat}
              type="button"
            >
              <Plus className="size-3.5" />New chat
            </button>
          )}
        </div>
      )}
      {!hasConversation ? (
        <div className="flex flex-1 items-center justify-center bg-[#fbfcfc] px-4 py-10">
          <div className="w-full max-w-[560px] -translate-y-8">{composer}</div>
        </div>
      ) : (
        <>
          <Conversation className="min-h-0 flex-1 bg-[#fbfcfc]">
            <ConversationContent className="mx-auto w-full max-w-[560px] gap-4 p-4">
              {stream.messages.map((message, messageIndex) => {
                const role = message.type;
                if (isToolMessage(message)) {
                  if (message.name === "present_referral" && message.status === "error") {
                    return (
                      <p className="text-sm text-slate-600" key={message.id ?? message.tool_call_id}>
                        The referral card could not be displayed.
                      </p>
                    );
                  }
                  const presentation = presentations.get(
                    message.id ?? message.tool_call_id,
                  );
                  return presentation ? (
                    <ReferralUIMessage
                      key={message.id ?? message.tool_call_id}
                      message={presentation}
                      canRespond={false}
                      isLoading={false}
                      respond={respond}
                    />
                  ) : null;
                }
                if (role !== "human" && role !== "ai") return null;
                const metadata = savedMessages.find((saved) => saved.id === message.id)?.additional_kwargs ??
                  message.additional_kwargs;
                const attachment = metadata.referral as ReferralState | undefined;
                const text = typeof metadata.display_text === "string"
                  ? metadata.display_text
                  : typeof message.content === "string"
                  ? message.content
                  : message.content.map((part) =>
                      part.type === "text" && typeof part.text === "string" ? part.text : "",
                    ).join("");
                const replyOutputs = outputsByReply.get(messageIndex) ?? [];
                const reply = role === "ai" ? referralAssistantText(text) : text;
                const toolCalls = callsByTurn.get(messageIndex) ?? [];
                const currentTurn = messageIndex > lastHumanIndex;
                const activities = toolCalls.map((call) => {
                  const live = stream.toolCalls.find((tool) => tool.callId === call.id);
                  const result = resultsByCall.get(call.id ?? "");
                  const failed = live?.status === "error" ||
                    (result && isToolMessage(result) && result.status === "error");
                  const status = failed ? "Failed"
                    : result || live?.status === "finished" ? "Completed"
                    : currentTurn && reviewPending ? "Waiting for review"
                    : currentTurn && stream.isLoading ? "Running"
                    : currentTurn && displayError ? "Failed"
                    : "Stopped";
                  const detail = call.args.command ?? call.args.file_path ?? call.args.path;
                  return { id: call.id, name: call.name, status, detail };
                });
                const activeTool = activities.find((tool) => tool.status === "Running");
                return (
                  <Fragment key={message.id}>
                    {activities.length > 0 && (
                      <Message from="assistant">
                        <MessageContent className="w-full">
                          <Reasoning
                            isStreaming={Boolean(activeTool)}
                            title="Tool activity"
                          >
                            {activities.map((activity) => {
                              const Icon = activity.status === "Running" ? LoaderCircle
                                : activity.status === "Completed" ? Check
                                : activity.status === "Failed" ? CircleAlert
                                : Pause;
                              return (
                                <div className="flex items-center gap-2 text-xs" key={activity.id}>
                                  <Wrench aria-hidden="true" className="size-3.5 shrink-0" />
                                  <span className="min-w-0 flex-1 truncate text-slate-700"
                                    title={typeof activity.detail === "string" ? activity.detail : undefined}>
                                    <span className="font-medium">{activity.name}</span>
                                    {typeof activity.detail === "string" && (
                                      <span className="ml-2 text-slate-500">{activity.detail}</span>
                                    )}
                                  </span>
                                  <Icon aria-hidden="true" className={`ml-auto size-3.5 shrink-0 ${activity.status === "Running" ? "animate-spin" : ""}`} />
                                  <span role="status">{activity.status}</span>
                                </div>
                              );
                            })}
                          </Reasoning>
                        </MessageContent>
                      </Message>
                    )}
                    {(reply || replyOutputs.length > 0 || attachment?.pdf_path) && (
                      <Message
                        className={role === "human" ? "max-w-[85%] items-end" : undefined}
                        from={role === "human" ? "user" : "assistant"}
                      >
                        <p className={`text-[11px] font-medium text-slate-400 ${role === "human" ? "text-right" : ""}`}>
                          {role === "human" ? "You" : "Stream"}
                        </p>
                        {role === "human" && attachment?.pdf_path && !attachment.outcome && (
                          <MessageContent className="border border-stream-blue/15 group-[.is-user]:rounded-2xl group-[.is-user]:bg-stream-blue/10 group-[.is-user]:text-stream-navy">
                            <div className="flex items-center gap-3">
                              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-rose-50 text-stream-coral">
                                <FileText className="size-4" />
                              </span>
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium text-slate-800">
                                  {attachment.pdf_name ?? "Referral packet.pdf"}
                                </p>
                                <p className="text-xs text-slate-400">PDF attachment</p>
                              </div>
                            </div>
                          </MessageContent>
                        )}
                        {(reply || replyOutputs.length > 0) && (
                          <MessageContent className={role === "human"
                            ? "whitespace-pre-wrap break-words group-[.is-user]:rounded-2xl group-[.is-user]:bg-stream-blue/10 group-[.is-user]:text-stream-navy"
                            : "w-full break-words leading-relaxed text-slate-700"}>
                            {role === "ai"
                              ? reply && (
                                  <MessageResponse
                                    controls={{ code: false }}
                                    isAnimating={message.id === streamingMessageId}
                                  >
                                    {reply}
                                  </MessageResponse>
                                )
                              : text}
                            {replyOutputs.length > 0 && (
                              <ul aria-label="Generated files" className="mt-2 space-y-1">
                                {replyOutputs.map(({ name, path }) => (
                                  <li key={path}>
                                    <Link href={`/referrals/${stream.threadId}?${new URLSearchParams({ output: path })}`}
                                      aria-label={`Preview ${name}`}
                                      onClick={(event) => {
                                        if (onOpenOutput && !event.metaKey && !event.ctrlKey &&
                                            !event.shiftKey && !event.altKey) {
                                          event.preventDefault();
                                          onOpenOutput(path);
                                        }
                                      }}
                                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-stream-blue hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-stream-blue">
                                      <FileText aria-hidden="true" className="size-4 shrink-0" />
                                      <span className="truncate">{name}</span>
                                    </Link>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </MessageContent>
                        )}
                      </Message>
                    )}
                    {message.id === referralUIMessageId && <>{referralUI}{reviewConversation}</>}
                  </Fragment>
                );
              })}

              {!referralUIMessageId && <>{referralUI}{reviewConversation}</>}

              {isWorking && !hasActiveToolCall && !lastAssistantText.trim() && (
                <Message from="assistant">
                  <MessageContent className="text-sm font-medium">
                    <Reasoning isStreaming title={uploadPhase === "uploading" ? "Uploading PDF…" : "Thinking…"} />
                  </MessageContent>
                </Message>
              )}

              {displayError && (
                <Message from="assistant">
                  <MessageContent className="border border-rose-200 bg-rose-50 text-sm text-rose-700">
                    {displayError}
                  </MessageContent>
                </Message>
              )}
            </ConversationContent>
            <ConversationScrollButton />
          </Conversation>

          <div className="border-t border-slate-100 bg-white p-4">
            <div className="mx-auto w-full max-w-[560px]">
              {composer}
            </div>
          </div>
        </>
      )}
    </aside>
  );
}

export function ReferralConversation(props: ConversationProps) {
  return (
    <PromptInputProvider>
      <ReferralChatPanel {...props} />
    </PromptInputProvider>
  );
}

function ChatSession({ onReferralChange, threadId, onReset }: ChatSessionProps) {
  const stream = useStream<Record<string, unknown>, ReviewInterrupt>({
    apiUrl: AGENT_SERVER_URL,
    assistantId: ASSISTANT_ID,
    threadId,
    onCompleted: onReferralChange,
    onThreadId: onReferralChange,
    optimistic: false,
  });

  const activeThreadId = stream.threadId;
  const interruptId = stream.interrupt?.id;
  const { client, isLoading } = stream;
  useEffect(() => {
    if (!activeThreadId || !interruptId || isLoading) return;
    let active = true;
    // A review can finish on the separate referral page. Reload the saved
    // conversation once it is idle so this chat does not stay paused.
    const timer = window.setInterval(async () => {
      try {
        const thread = await client.threads.get(activeThreadId);
        if (active && thread.status === "idle") onReset(activeThreadId);
      } catch {
        // Keep the current conversation and retry on the next interval.
      }
    }, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [activeThreadId, interruptId, isLoading, client, onReset]);

  const outputs = useReferralOutputs(
    activeThreadId, isLoading ? null : stream.messages.length,
  );
  return <ReferralConversation stream={stream} outputs={outputs?.files}
    onNewChat={() => onReset(null)} />;

}

export function ReferralChat(props: ReferralChatProps) {
  const [session, setSession] = useState({
    threadId: null as string | null,
    version: 0,
  });
  const reset = useCallback((threadId: string | null) => {
    setSession((current) => ({ threadId, version: current.version + 1 }));
  }, []);
  return (
    <ChatSession
      {...props}
      key={session.version}
      onReset={reset}
      threadId={session.threadId}
    />
  );
}
