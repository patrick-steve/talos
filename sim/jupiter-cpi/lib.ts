// Pure helpers for the Jupiter Perps CPI proof: read mainnet program accounts and judge the run.
// Imports only node: modules so the root typecheck and unit tests need none of this folder's deps.

// ELF64 header fields, https://refspecs.linuxfoundation.org/elf/gabi4+/ch4.eheader.html
const ELF_MAGIC = [0x7f, 0x45, 0x4c, 0x46]; // "\x7fELF"
const E_SHOFF = 0x28; // u64: section header table offset
const E_SHENTSIZE = 0x3a; // u16: section header entry size
const E_SHNUM = 0x3c; // u16: section header count

// Upgradeable loader state, https://github.com/anza-xyz/agave/blob/master/sdk/program/src/bpf_loader_upgradeable.rs
// Program = tag 2 (u32) + programdata_address; ProgramData = tag (4) + slot (8) + Option<authority> (1 + 32).
const LOADER_TAG_PROGRAM = 2;
export const PROGRAM_DATA_HEADER = 45;

// Jupiter Perps error 6033 = 0x1791 CPINotAllowed (from its on-chain IDL).
export const CPI_BLOCKED = /CPINotAllowed|6033|0x1791/;

/** Real ELF length: ProgramData accounts are zero-padded past the end of the section header table. */
export function elfLength(bytes: Uint8Array): number {
  if (bytes.length < 0x40 || ELF_MAGIC.some((b, i) => bytes[i] !== b)) throw new Error("not an ELF file");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end =
    Number(view.getBigUint64(E_SHOFF, true)) + view.getUint16(E_SHENTSIZE, true) * view.getUint16(E_SHNUM, true);
  if (end > bytes.length) throw new Error(`ELF section headers end at ${end}, past ${bytes.length} bytes`);
  return end;
}

/** The ProgramData account address stored in an upgradeable Program account. */
export function programDataAddress(programAccount: Uint8Array): Uint8Array {
  const tag = new DataView(programAccount.buffer, programAccount.byteOffset, 4).getUint32(0, true);
  if (tag !== LOADER_TAG_PROGRAM) throw new Error(`loader tag ${tag}, expected ${LOADER_TAG_PROGRAM} (Program)`);
  return programAccount.slice(4, 36);
}

export interface Case {
  label: string;
  ok: boolean;
  ownerMatches?: boolean;
  logs: string[];
}

/** A case passes when it succeeded, recorded the right owner (if checked) and never hit CPINotAllowed. */
export function verdict(cases: Case[]): { pass: boolean; line: string; failures: string[] } {
  const failures = cases.flatMap((c) => {
    if (!c.ok) return [`${c.label}: transaction failed`];
    if (c.ownerMatches === false) return [`${c.label}: PositionRequest owner is not the vault PDA`];
    if (c.logs.some((l) => CPI_BLOCKED.test(l))) return [`${c.label}: CPINotAllowed in logs`];
    return [];
  });
  const passed = cases.length - failures.length;
  return { pass: cases.length > 0 && failures.length === 0, line: `${passed}/${cases.length} OK`, failures };
}
