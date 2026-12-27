// SPDX-License-Identifier: Apache-2.0
// What a seller's live card must declare for a buyer to send to it (D-058, D-064).
import { NEGOTIATION_EXTENSION_URI } from '../../src/shared/negotiation/contract.js';
import { ORDER_EXTENSION_URI } from '../../src/shared/order/contract.js';
import { SIGNED_REQUEST_EXTENSION_URI } from '../../src/shared/signatures/httpSignature.js';

export function asSignedSeller(card: unknown): Record<string, unknown> {
  return {
    ...(card as Record<string, unknown>),
    capabilities: {
      streaming: false,
      pushNotifications: false,
      extensions: [
        { uri: SIGNED_REQUEST_EXTENSION_URI, description: 'signed requests', required: true },
        { uri: NEGOTIATION_EXTENSION_URI, description: 'negotiation', required: true },
        { uri: ORDER_EXTENSION_URI, description: 'order', required: false },
      ],
    },
    securitySchemes: { aenSignature: { httpAuthSecurityScheme: { scheme: 'AEN-Signature' } } },
    securityRequirements: [{ schemes: { aenSignature: { list: [] } } }],
  };
}
