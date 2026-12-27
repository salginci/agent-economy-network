// SPDX-License-Identifier: Apache-2.0
// The answers already given, so that a retried message is not applied twice. EXAMPLE ONLY: in memory and
// bounded. A retry older than the newest MAX_ANSWERS messages, or after a restart, is processed again.
// A real agent stores this with its business data.
import type { MessageStore } from '@aen/agent-sdk';

export const MAX_ANSWERS = 5000;

export function memoryMessageStore(max: number = MAX_ANSWERS): MessageStore {
  const answered = new Map<string, { digest: string; result: unknown }>();
  return {
    get: (caller, messageId) => answered.get(`${caller} ${messageId}`),
    put: (caller, messageId, entry) => {
      answered.set(`${caller} ${messageId}`, entry);
      if (answered.size > max) answered.delete(answered.keys().next().value as string);
    },
  };
}
