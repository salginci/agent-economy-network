// SPDX-License-Identifier: Apache-2.0
// Identifiers are UUIDv7 unless stated otherwise (data-model.md conventions).
import { randomUUIDv7 } from 'node:crypto';

export const newId = (): string => randomUUIDv7();
