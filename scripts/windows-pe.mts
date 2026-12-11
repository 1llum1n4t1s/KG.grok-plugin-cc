import fs from "node:fs";
import path from "node:path";

/** Windows helper の配布 exe を検査する純粋関数群（PE を TypeScript で直接読む）。 */
export const peMachines = { ia32: 0x14c, x64: 0x8664, arm64: 0xaa64 } as const;
export type PeArchitecture = keyof typeof peMachines;

const IMAGE_FILE_LARGE_ADDRESS_AWARE = 0x20;
const DLL_HIGH_ENTROPY_VA = 0x20;
const DLL_DYNAMIC_BASE = 0x40;
const DLL_NX_COMPAT = 0x100;
const DLL_NO_SEH = 0x400;
const DLL_TERMINAL_SERVER_AWARE = 0x8000;

// 許可する import は Windows 標準の DLL（UCRT は api-ms-win-crt-* 経由）だけ。MinGW 実行時 DLL は静的結合のため出てはならない。
export const allowedImports: readonly RegExp[] = [/^kernel32\.dll$/, /^ntdll\.dll$/, /^bcryptprimitives\.dll$/, /^ucrtbase\.dll$/,
  /^api-ms-win-core-[a-z0-9-]+\.dll$/, /^api-ms-win-crt-[a-z0-9-]+\.dll$/];

export function isAllowedImport(name: string): boolean {
  return allowedImports.some((pattern) => pattern.test(name.toLowerCase()));
}

export function readPeImports(data: Buffer): { machine: number; timestamp: number; characteristics: number; dllCharacteristics: number; imports: string[] } {
  const peOffset = data.readUInt32LE(0x3c);
  if (data.toString("latin1", peOffset, peOffset + 4) !== "PE\0\0") throw new Error("Not a PE file.");
  const coff = peOffset + 4;
  const machine = data.readUInt16LE(coff);
  const sectionCount = data.readUInt16LE(coff + 2);
  const timestamp = data.readUInt32LE(coff + 4);
  const optionalSize = data.readUInt16LE(coff + 16);
  const characteristics = data.readUInt16LE(coff + 18);
  const optional = coff + 20;
  const magic = data.readUInt16LE(optional);
  if (magic !== 0x10b && magic !== 0x20b) throw new Error("Unknown PE optional header.");
  const dllCharacteristics = data.readUInt16LE(optional + 70);
  const directories = optional + (magic === 0x20b ? 112 : 96);
  const sections = optional + optionalSize;
  const toOffset = (rva: number): number => {
    for (let index = 0; index < sectionCount; index++) {
      const section = sections + index * 40;
      const virtualSize = data.readUInt32LE(section + 8);
      const virtualAddress = data.readUInt32LE(section + 12);
      const rawSize = data.readUInt32LE(section + 16);
      const rawPointer = data.readUInt32LE(section + 20);
      if (rva >= virtualAddress && rva < virtualAddress + Math.max(virtualSize, rawSize)) return rawPointer + (rva - virtualAddress);
    }
    throw new Error(`RVA 0x${rva.toString(16)} is outside every section.`);
  };
  const readString = (offset: number): string => {
    const end = data.indexOf(0, offset);
    if (end < 0) throw new Error("Unterminated string in PE.");
    return data.toString("latin1", offset, end);
  };
  const imports: string[] = [];
  // 通常 import（index 1, 20 バイト, name は +12）と delay import（index 13, 32 バイト, name は +4）。
  for (const [index, size, nameField] of [[1, 20, 12], [13, 32, 4]] as const) {
    const rva = data.readUInt32LE(directories + index * 8);
    if (!rva) continue;
    for (let offset = toOffset(rva); ; offset += size) {
      const nameRva = data.readUInt32LE(offset + nameField);
      if (!nameRva) break;
      imports.push(readString(toOffset(nameRva)));
    }
  }
  return { machine, timestamp, characteristics, dllCharacteristics, imports };
}

/** 問題の一覧を返す（空なら合格）。読み取れない（切り詰め・破損）場合は例外にする。 */
export function inspectPe(file: string | Buffer, arch: PeArchitecture): string[] {
  const pe = readPeImports(typeof file === "string" ? fs.readFileSync(file) : file);
  const problems: string[] = [];
  if (pe.machine !== peMachines[arch]) problems.push(`Machine 0x${pe.machine.toString(16)} (expected 0x${peMachines[arch].toString(16)})`);
  if (pe.timestamp !== 0) problems.push(`TimeDateStamp ${pe.timestamp} (expected 0)`);
  let required = DLL_DYNAMIC_BASE | DLL_NX_COMPAT | DLL_TERMINAL_SERVER_AWARE;
  if (arch !== "ia32") required |= DLL_HIGH_ENTROPY_VA;
  if ((pe.dllCharacteristics & required) !== required) problems.push(`DllCharacteristics 0x${pe.dllCharacteristics.toString(16)} lacks 0x${(required & ~pe.dllCharacteristics).toString(16)}`);
  if (arch === "ia32" && !(pe.characteristics & IMAGE_FILE_LARGE_ADDRESS_AWARE)) problems.push("LARGE_ADDRESS_AWARE is not set");
  if (arch === "ia32" && !(pe.dllCharacteristics & DLL_NO_SEH)) problems.push("NO_SEH is not set");
  for (const name of pe.imports) {
    if (!isAllowedImport(name)) problems.push(`unexpected import DLL ${name}`);
  }
  return problems;
}

/** バイト列を latin1 の小文字にした文字列（ASCII の大小・UTF-8 / UTF-16LE の ASCII 部分を同じ形で探せる）。 */
function foldBytes(bytes: Buffer): string {
  return bytes.toString("latin1").toLowerCase();
}

/** exe にビルド環境のパスが埋め込まれていれば、該当する location を返す。`\` と `/`、UTF-8 と UTF-16LE、大小文字の混在を区別しない。 */
export function findPathLeaks(file: string | Buffer, locations: readonly string[]): string[] {
  const haystack = foldBytes(typeof file === "string" ? fs.readFileSync(file) : file);
  const leaks: string[] = [];
  for (const location of new Set(locations.filter(Boolean).map((item) => path.win32.resolve(item)))) {
    const variants = [location, location.replaceAll("\\", "/")];
    const found = variants.some((variant) => [Buffer.from(variant, "utf8"), Buffer.from(variant, "utf16le")]
      .some((needle) => haystack.includes(foldBytes(needle))));
    if (found) leaks.push(location);
  }
  return leaks;
}
