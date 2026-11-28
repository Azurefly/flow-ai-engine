import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Maximize2, MessageSquare, Minimize2, Settings2, X } from "lucide-react";
import type { ConsoleRoute } from "@shared/console-route";
import type { AssistantPage } from "./assistant-starters";

const AssistantChat = lazy(() => import("./AssistantChat"));

export type AssistantContext = { projectId?: string; workflowId?: string };
export type AssistantNavigation = (route: ConsoleRoute) => void;

export function AssistantLauncher({
  isAdmin,
  userId,
  context,
  page,
  openRequest,
  scopeNotice,
  onNavigate,
}: {
  isAdmin: boolean;
  userId: number;
  context: AssistantContext;
  page?: AssistantPage;
  openRequest?: number;
  scopeNotice?: string;
  onNavigate: AssistantNavigation;
}) {
  const [open, setOpen] = useState(false);
  const [visited, setVisited] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const lastOpenRequest = useRef<number | undefined>(undefined);
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (open) heading.current?.focus();
  }, [open]);
  useEffect(() => {
    if (openRequest === undefined || openRequest === lastOpenRequest.current) return;
    lastOpenRequest.current = openRequest;
    setVisited(true);
    setOpen(true);
  }, [openRequest]);
  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        data-motion-lift=""
        aria-label="打开流程助手"
        title="流程助手"
        aria-expanded={open}
        aria-controls={visited ? "flow-assistant-panel" : undefined}
        className="inline-flex size-10 shrink-0 items-center justify-center rounded-md text-primary hover:bg-muted"
        onClick={() => {
          if (open) return close();
          setVisited(true);
          setOpen(true);
        }}
      >
        <MessageSquare size={18} />
      </button>
      {visited && createPortal(
        <section
          id="flow-assistant-panel"
          aria-labelledby="flow-assistant-heading"
          hidden={!open}
          className={`fixed right-2 bottom-2 z-40 flex h-[min(39rem,calc(100dvh-1rem))] flex-col overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-2xl sm:right-4 sm:bottom-4 ${expanded ? "w-[min(43rem,calc(100vw-1rem))]" : "w-[min(26rem,calc(100vw-1rem))]"}`}
          style={{ display: open ? undefined : "none" }}
          onKeyDown={event => {
            if (
              event.key !== "Escape" ||
              event.defaultPrevented ||
              !event.currentTarget.contains(event.target as Node)
            ) return;
            event.stopPropagation();
            close();
          }}
        >
          <header className="flex items-center gap-2 border-b px-4 py-2">
            <MessageSquare size={18} className="text-primary" />
            <h2
              ref={heading}
              tabIndex={-1}
              id="flow-assistant-heading"
              className="mr-auto font-semibold"
            >
              流程助手
            </h2>
            {isAdmin && (
              <button
                type="button"
                aria-label="管理 Agent"
                title="管理 Agent"
                className="rounded-md p-2 hover:bg-muted"
                onClick={() => {
                  setOpen(false);
                  onNavigate({ section: "system", view: "agents" });
                }}
              >
                <Settings2 size={18} />
              </button>
            )}
            <button
              type="button"
              aria-label={expanded ? "恢复助手宽度" : "展开助手"}
              className="hidden rounded-md p-2 hover:bg-muted sm:block"
              onClick={() => setExpanded(value => !value)}
            >
              {expanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            </button>
            <button
              type="button"
              aria-label="收起助手"
              className="rounded-md p-2 hover:bg-muted"
              onClick={close}
            >
              <X size={18} />
            </button>
          </header>
          <Suspense
            fallback={
              <p role="status" className="p-4">
                正在加载对话…
              </p>
            }
          >
            {scopeNotice ? <p className="p-4" role="status">{scopeNotice}</p> : <AssistantChat
              userId={userId}
              context={context}
              page={page}
              isAdmin={isAdmin}
              onNavigate={route => {
                close();
                onNavigate(route);
              }}
            />}
          </Suspense>
        </section>,
        trigger.current?.closest("main") ?? document.body
      )}
    </>
  );
}
