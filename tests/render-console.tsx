import React, { type ReactElement } from "react";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import { trpc } from "../client/src/lib/trpc";

/** Render with the application's query hooks. The only substituted boundary is the server response. */
export function renderConsole(element: ReactElement, handlers: Record<string, (input: any) => unknown>) {
  const requests: { path: string; input: unknown }[] = [];
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  const client = trpc.createClient({ links: [() => ({ op }) => observable(observer => {
    requests.push({ path: op.path, input: op.input });
    Promise.resolve().then(() => {
      if (!handlers[op.path]) throw new Error("测试缺少服务回执 " + op.path);
      return handlers[op.path](op.input);
    }).then(data => {
      observer.next({ result: { data } });
      observer.complete();
    }, error => observer.error(TRPCClientError.from(error)));
  })] });
  return {
    ...render(element, { wrapper: ({ children }) => <trpc.Provider client={client} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </trpc.Provider> }),
    requests,
  };
}
