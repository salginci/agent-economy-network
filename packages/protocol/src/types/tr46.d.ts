// SPDX-License-Identifier: Apache-2.0
// Minimal type declarations for tr46 6.x (ships without types). Only the API the Registry uses.
declare module 'tr46' {
  export interface Tr46Options {
    checkBidi?: boolean;
    checkHyphens?: boolean;
    checkJoiners?: boolean;
    ignoreInvalidPunycode?: boolean;
    transitionalProcessing?: boolean;
    useSTD3ASCIIRules?: boolean;
    verifyDNSLength?: boolean;
  }
  /** Returns the ASCII form, or null when the input fails UTS #46 processing. */
  export function toASCII(domainName: string, options?: Tr46Options): string | null;
  export function toUnicode(
    domainName: string,
    options?: Tr46Options,
  ): { domain: string; error: boolean };
}
