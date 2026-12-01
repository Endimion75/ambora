import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { Readable, Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32, createInflateRaw, deflateRawSync } from 'node:zlib'
import { isSafeManagedSegment } from './collectCampaignMedia'

const SIG_LOCAL_FILE_HEADER = 0x04034b50
const SIG_CENTRAL_DIR_HEADER = 0x02014b50
const SIG_EOCD = 0x06054b50
const SIG_ZIP64_EOCD = 0x06064b50
const SIG_ZIP64_EOCD_LOCATOR = 0x07064b50

const METHOD_STORE = 0
const METHOD_DEFLATE = 8

const GPBF_ENCRYPTED = 0x0001
const GPBF_DATA_DESCRIPTOR = 0x0008
const GPBF_UTF8 = 0x0800

const MAX_UINT16 = 0xffff
const MAX_UINT32 = 0xffffffff
const MAX_EOCD_COMMENT = 0xffff
const CHUNK_SIZE = 64 * 1024
const MAX_ENTRY_NAME_LENGTH = 512
const MAX_ENTRY_DEPTH = 8

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f]/
const WINDOWS_DRIVE_PREFIX_RE = /^[a-zA-Z]:/

export interface ZipReadLimits {
  maxEntries: number
  maxCentralDirectoryBytes: number
  maxSingleEntryBytes: number
  maxTotalUncompressedBytes: number
}

export const DEFAULT_ZIP_READ_LIMITS: ZipReadLimits = {
  maxEntries: 50_100,
  maxCentralDirectoryBytes: 32 * 1024 * 1024,
  maxSingleEntryBytes: 2 * 1024 * 1024 * 1024, // 2 GiB per audio file
  maxTotalUncompressedBytes: 20 * 1024 * 1024 * 1024, // 20 GiB total RPG audio library
}

export interface ZipArchiveEntry {
  name: string
  isDirectory: boolean
  compressionMethod: number
  crc32: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
  dataOffset: number
}

interface WrittenEntryRecord {
  nameBytes: Buffer
  compressionMethod: number
  dosTime: number
  dosDate: number
  crc32: number
  compressedSize: bigint
  uncompressedSize: bigint
  localHeaderOffset: bigint
}

/**
 * Inspect leading file bytes for standard PKWARE ZIP magic signatures
 * (Local File Header `PK\x03\x04` or Empty Archive EOCD `PK\x05\x06`).
 */
export function isZipMagic(header: Buffer): boolean {
  if (header.length < 4) return false
  const sig = header.readUInt32LE(0)
  return sig === SIG_LOCAL_FILE_HEADER || sig === SIG_EOCD
}

/**
 * Validate a ZIP entry name against Zip Slip traversal, absolute paths,
 * backslashes, Windows drive prefixes, Windows reserved names, prohibited
 * characters, control characters, and excessive depth.
 */
export function validateZipEntryName(rawName: string):
  | {
      ok: true
      normalizedName: string
      isDirectory: boolean
    }
  | { ok: false; error: string } {
  if (typeof rawName !== 'string' || rawName.length === 0) {
    return { ok: false, error: 'Archive contains an empty entry name' }
  }
  if (rawName.length > MAX_ENTRY_NAME_LENGTH) {
    return { ok: false, error: 'Archive entry path is too long' }
  }
  if (CONTROL_CHAR_RE.test(rawName)) {
    return { ok: false, error: 'Archive entry path contains control characters' }
  }
  if (rawName.includes('\\')) {
    return { ok: false, error: 'Archive entry path contains unsafe backslash separators' }
  }
  if (rawName.startsWith('/')) {
    return { ok: false, error: 'Archive entry path cannot be absolute' }
  }
  if (WINDOWS_DRIVE_PREFIX_RE.test(rawName)) {
    return { ok: false, error: 'Archive entry path cannot include a drive letter' }
  }

  const isDirectory = rawName.endsWith('/')
  const trimmed = isDirectory ? rawName.slice(0, -1) : rawName
  if (trimmed.length === 0) {
    return { ok: false, error: 'Archive contains an invalid root directory entry' }
  }

  const segments = trimmed.split('/')
  if (segments.length > MAX_ENTRY_DEPTH) {
    return { ok: false, error: 'Archive entry path exceeds maximum directory depth' }
  }

  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      return { ok: false, error: `Archive contains unsafe path segment in "${rawName}"` }
    }
    if (!isSafeManagedSegment(segment)) {
      return { ok: false, error: `Archive contains unsafe entry name "${rawName}"` }
    }
  }

  return { ok: true, normalizedName: rawName, isDirectory }
}

function encodeDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()))
  const month = date.getMonth() + 1
  const day = date.getDate()
  const hours = date.getHours()
  const minutes = date.getMinutes()
  const seconds = Math.floor(date.getSeconds() / 2)
  const dosTime = (hours << 11) | (minutes << 5) | seconds
  const dosDate = ((year - 1980) << 9) | (month << 5) | day
  return { dosTime, dosDate }
}

async function writeAll(handle: FileHandle, buffer: Buffer): Promise<void> {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset, null)
    if (bytesWritten <= 0) {
      throw new Error('Failed to write bytes to ZIP archive')
    }
    offset += bytesWritten
  }
}

async function readExact(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length)
  let totalRead = 0
  while (totalRead < length) {
    const { bytesRead } = await handle.read(
      buffer,
      totalRead,
      length - totalRead,
      position + totalRead,
    )
    if (bytesRead === 0) {
      throw new Error('Unexpected end of ZIP archive')
    }
    totalRead += bytesRead
  }
  return buffer
}

function toSafeNumber(value: bigint, label: string): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`Archive ${label} exceeds supported range`)
  }
  return Number(value)
}

/**
 * Streaming ZIP / ZIP64 writer backed by a Node.js `FileHandle`.
 * Streams file entries in 64 KiB chunks with constant memory usage and verifies
 * exact byte length and CRC-32 as bytes are written.
 */
export class StreamingZipWriter {
  private readonly handle: FileHandle
  private readonly entries: WrittenEntryRecord[] = []
  private readonly seenLowerNames = new Set<string>()
  private offset = 0n
  private closed = false

  private constructor(handle: FileHandle) {
    this.handle = handle
  }

  static async create(outputPath: string, flags: 'w' | 'wx' = 'wx'): Promise<StreamingZipWriter> {
    const handle = await open(outputPath, flags, 0o666)
    return new StreamingZipWriter(handle)
  }

  private assertUniqueSafeName(entryName: string): Buffer {
    const check = validateZipEntryName(entryName)
    if (!check.ok || check.isDirectory) {
      throw new Error(check.ok ? 'Expected file entry name' : check.error)
    }
    const lower = entryName.toLowerCase()
    if (this.seenLowerNames.has(lower)) {
      throw new Error(`Duplicate archive entry "${entryName}"`)
    }
    this.seenLowerNames.add(lower)
    return Buffer.from(entryName, 'utf8')
  }

  private async writeLocalHeader(
    nameBytes: Buffer,
    method: number,
    dosTime: number,
    dosDate: number,
    entryCrc: number,
    compressedSize: bigint,
    uncompressedSize: bigint,
  ): Promise<bigint> {
    const localHeaderOffset = this.offset
    const needsZip64 =
      compressedSize >= BigInt(MAX_UINT32) || uncompressedSize >= BigInt(MAX_UINT32)
    const extra = needsZip64 ? Buffer.alloc(20) : Buffer.alloc(0)
    if (needsZip64) {
      extra.writeUInt16LE(0x0001, 0)
      extra.writeUInt16LE(16, 2)
      extra.writeBigUInt64LE(uncompressedSize, 4)
      extra.writeBigUInt64LE(compressedSize, 12)
    }

    const header = Buffer.alloc(30)
    header.writeUInt32LE(SIG_LOCAL_FILE_HEADER, 0)
    header.writeUInt16LE(needsZip64 ? 45 : 20, 4)
    header.writeUInt16LE(GPBF_UTF8, 6)
    header.writeUInt16LE(method, 8)
    header.writeUInt16LE(dosTime, 10)
    header.writeUInt16LE(dosDate, 12)
    header.writeUInt32LE(entryCrc >>> 0, 14)
    header.writeUInt32LE(needsZip64 ? MAX_UINT32 : Number(compressedSize), 18)
    header.writeUInt32LE(needsZip64 ? MAX_UINT32 : Number(uncompressedSize), 22)
    header.writeUInt16LE(nameBytes.length, 26)
    header.writeUInt16LE(extra.length, 28)

    await writeAll(this.handle, header)
    await writeAll(this.handle, nameBytes)
    if (extra.length > 0) {
      await writeAll(this.handle, extra)
    }
    this.offset += BigInt(header.length + nameBytes.length + extra.length)
    return localHeaderOffset
  }

  /** Add an in-memory buffer (e.g. `manifest.json`) with optional DEFLATE compression. */
  async addBufferEntry(
    entryName: string,
    data: Buffer,
    options?: { compress?: boolean; mtime?: Date },
  ): Promise<void> {
    if (this.closed) throw new Error('ZIP writer is already closed')
    const nameBytes = this.assertUniqueSafeName(entryName)
    const { dosTime, dosDate } = encodeDosDateTime(options?.mtime ?? new Date())
    const entryCrc = crc32(data) >>> 0

    let method = METHOD_STORE
    let payload = data
    if (options?.compress) {
      const deflated = deflateRawSync(data, { level: 6 })
      if (deflated.length < data.length) {
        method = METHOD_DEFLATE
        payload = deflated
      }
    }

    const compressedSize = BigInt(payload.length)
    const uncompressedSize = BigInt(data.length)
    const localHeaderOffset = await this.writeLocalHeader(
      nameBytes,
      method,
      dosTime,
      dosDate,
      entryCrc,
      compressedSize,
      uncompressedSize,
    )

    if (payload.length > 0) {
      await writeAll(this.handle, payload)
      this.offset += compressedSize
    }

    this.entries.push({
      nameBytes,
      compressionMethod: method,
      dosTime,
      dosDate,
      crc32: entryCrc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    })
  }

  /**
   * Stream a local file into the ZIP archive using STORE (method 0) with live
   * byte-length, CRC-32, and optional SHA-256 verification so written bytes are
   * guaranteed to match the manifest while keeping memory usage constant.
   */
  async addStoredFileEntry(
    entryName: string,
    sourcePath: string,
    expectedSize: number,
    expectedCrc32: number,
    onChunk?: (bytes: number) => void,
    mtime?: Date,
    expectedSha256?: string,
  ): Promise<void> {
    if (this.closed) throw new Error('ZIP writer is already closed')
    const nameBytes = this.assertUniqueSafeName(entryName)
    const { dosTime, dosDate } = encodeDosDateTime(mtime ?? new Date())
    const sizeBig = BigInt(expectedSize)

    const localHeaderOffset = await this.writeLocalHeader(
      nameBytes,
      METHOD_STORE,
      dosTime,
      dosDate,
      expectedCrc32 >>> 0,
      sizeBig,
      sizeBig,
    )

    let writtenBytes = 0
    let runningCrc = 0
    const sha256 = expectedSha256 ? createHash('sha256') : null

    const sink = new Writable({
      write: (chunk: Buffer, _encoding, callback) => {
        writtenBytes += chunk.length
        if (writtenBytes > expectedSize) {
          callback(new Error('Source audio file changed size while creating archive'))
          return
        }
        runningCrc = crc32(chunk, runningCrc) >>> 0
        sha256?.update(chunk)
        writeAll(this.handle, chunk)
          .then(() => {
            this.offset += BigInt(chunk.length)
            onChunk?.(chunk.length)
            callback()
          })
          .catch((error) => callback(error instanceof Error ? error : new Error(String(error))))
      },
    })

    await pipeline(createReadStream(sourcePath, { highWaterMark: CHUNK_SIZE }), sink)

    const actualSha256 = sha256?.digest('hex')
    if (
      writtenBytes !== expectedSize ||
      runningCrc !== expectedCrc32 >>> 0 ||
      (expectedSha256 !== undefined && actualSha256 !== expectedSha256)
    ) {
      throw new Error('Source audio file changed while creating archive')
    }

    this.entries.push({
      nameBytes,
      compressionMethod: METHOD_STORE,
      dosTime,
      dosDate,
      crc32: expectedCrc32 >>> 0,
      compressedSize: sizeBig,
      uncompressedSize: sizeBig,
      localHeaderOffset,
    })
  }

  /** Compute exact central directory byte size for the currently added entries. */
  getCentralDirectoryByteSize(): number {
    let total = 0
    for (const entry of this.entries) {
      const needUncomp64 = entry.uncompressedSize >= BigInt(MAX_UINT32)
      const needComp64 = entry.compressedSize >= BigInt(MAX_UINT32)
      const needOffset64 = entry.localHeaderOffset >= BigInt(MAX_UINT32)
      const z64Count = Number(needUncomp64) + Number(needComp64) + Number(needOffset64)
      const extraLen = z64Count > 0 ? 4 + z64Count * 8 : 0
      total += 46 + entry.nameBytes.length + extraLen
    }
    return total
  }

  async finalize(): Promise<void> {
    if (this.closed) return
    const cdOffset = this.offset

    for (const entry of this.entries) {
      const needUncomp64 = entry.uncompressedSize >= BigInt(MAX_UINT32)
      const needComp64 = entry.compressedSize >= BigInt(MAX_UINT32)
      const needOffset64 = entry.localHeaderOffset >= BigInt(MAX_UINT32)
      const zip64Values: bigint[] = []
      if (needUncomp64) zip64Values.push(entry.uncompressedSize)
      if (needComp64) zip64Values.push(entry.compressedSize)
      if (needOffset64) zip64Values.push(entry.localHeaderOffset)

      const needsZip64 = zip64Values.length > 0
      const extra = needsZip64 ? Buffer.alloc(4 + zip64Values.length * 8) : Buffer.alloc(0)
      if (needsZip64) {
        extra.writeUInt16LE(0x0001, 0)
        extra.writeUInt16LE(zip64Values.length * 8, 2)
        for (let i = 0; i < zip64Values.length; i += 1) {
          extra.writeBigUInt64LE(zip64Values[i], 4 + i * 8)
        }
      }

      const header = Buffer.alloc(46)
      header.writeUInt32LE(SIG_CENTRAL_DIR_HEADER, 0)
      header.writeUInt16LE(needsZip64 ? 45 : 20, 4)
      header.writeUInt16LE(needsZip64 ? 45 : 20, 6)
      header.writeUInt16LE(GPBF_UTF8, 8)
      header.writeUInt16LE(entry.compressionMethod, 10)
      header.writeUInt16LE(entry.dosTime, 12)
      header.writeUInt16LE(entry.dosDate, 14)
      header.writeUInt32LE(entry.crc32 >>> 0, 16)
      header.writeUInt32LE(needComp64 ? MAX_UINT32 : Number(entry.compressedSize), 20)
      header.writeUInt32LE(needUncomp64 ? MAX_UINT32 : Number(entry.uncompressedSize), 24)
      header.writeUInt16LE(entry.nameBytes.length, 28)
      header.writeUInt16LE(extra.length, 30)
      header.writeUInt16LE(0, 32) // comment length
      header.writeUInt16LE(0, 34) // disk number start
      header.writeUInt16LE(0, 36) // internal file attributes
      header.writeUInt32LE(0, 38) // external file attributes
      header.writeUInt32LE(needOffset64 ? MAX_UINT32 : Number(entry.localHeaderOffset), 42)

      await writeAll(this.handle, header)
      await writeAll(this.handle, entry.nameBytes)
      if (extra.length > 0) {
        await writeAll(this.handle, extra)
      }
      this.offset += BigInt(header.length + entry.nameBytes.length + extra.length)
    }

    const cdSize = this.offset - cdOffset
    const entryCount = BigInt(this.entries.length)
    const needsZip64Eocd =
      entryCount >= BigInt(MAX_UINT16) ||
      cdSize >= BigInt(MAX_UINT32) ||
      cdOffset >= BigInt(MAX_UINT32)

    if (needsZip64Eocd) {
      const zip64EocdOffset = this.offset
      const zip64Eocd = Buffer.alloc(56)
      zip64Eocd.writeUInt32LE(SIG_ZIP64_EOCD, 0)
      zip64Eocd.writeBigUInt64LE(44n, 4)
      zip64Eocd.writeUInt16LE(45, 12)
      zip64Eocd.writeUInt16LE(45, 14)
      zip64Eocd.writeUInt32LE(0, 16)
      zip64Eocd.writeUInt32LE(0, 20)
      zip64Eocd.writeBigUInt64LE(entryCount, 24)
      zip64Eocd.writeBigUInt64LE(entryCount, 32)
      zip64Eocd.writeBigUInt64LE(cdSize, 40)
      zip64Eocd.writeBigUInt64LE(cdOffset, 48)
      await writeAll(this.handle, zip64Eocd)
      this.offset += BigInt(zip64Eocd.length)

      const locator = Buffer.alloc(20)
      locator.writeUInt32LE(SIG_ZIP64_EOCD_LOCATOR, 0)
      locator.writeUInt32LE(0, 4)
      locator.writeBigUInt64LE(zip64EocdOffset, 8)
      locator.writeUInt32LE(1, 16)
      await writeAll(this.handle, locator)
      this.offset += BigInt(locator.length)
    }

    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(SIG_EOCD, 0)
    eocd.writeUInt16LE(0, 4)
    eocd.writeUInt16LE(0, 6)
    eocd.writeUInt16LE(entryCount >= BigInt(MAX_UINT16) ? MAX_UINT16 : Number(entryCount), 8)
    eocd.writeUInt16LE(entryCount >= BigInt(MAX_UINT16) ? MAX_UINT16 : Number(entryCount), 10)
    eocd.writeUInt32LE(cdSize >= BigInt(MAX_UINT32) ? MAX_UINT32 : Number(cdSize), 12)
    eocd.writeUInt32LE(cdOffset >= BigInt(MAX_UINT32) ? MAX_UINT32 : Number(cdOffset), 16)
    eocd.writeUInt16LE(0, 20)
    await writeAll(this.handle, eocd)
    this.offset += BigInt(eocd.length)

    this.closed = true
    await this.handle.close()
  }

  async abort(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.handle.close().catch(() => undefined)
  }
}

function parseZip64ExtraField(
  extra: Buffer,
  needUncomp: boolean,
  needComp: boolean,
  needOffset: boolean,
): { uncompressedSize?: bigint; compressedSize?: bigint; localHeaderOffset?: bigint } {
  let cursor = 0
  while (cursor + 4 <= extra.length) {
    const headerId = extra.readUInt16LE(cursor)
    const dataSize = extra.readUInt16LE(cursor + 2)
    cursor += 4
    if (cursor + dataSize > extra.length) break
    if (headerId === 0x0001) {
      let fieldCursor = cursor
      const end = cursor + dataSize
      const result: {
        uncompressedSize?: bigint
        compressedSize?: bigint
        localHeaderOffset?: bigint
      } = {}
      if (needUncomp) {
        if (fieldCursor + 8 > end) throw new Error('Invalid ZIP64 extra field (uncompressed size)')
        result.uncompressedSize = extra.readBigUInt64LE(fieldCursor)
        fieldCursor += 8
      }
      if (needComp) {
        if (fieldCursor + 8 > end) throw new Error('Invalid ZIP64 extra field (compressed size)')
        result.compressedSize = extra.readBigUInt64LE(fieldCursor)
        fieldCursor += 8
      }
      if (needOffset) {
        if (fieldCursor + 8 > end)
          throw new Error('Invalid ZIP64 extra field (local header offset)')
        result.localHeaderOffset = extra.readBigUInt64LE(fieldCursor)
      }
      return result
    }
    cursor += dataSize
  }
  throw new Error('Missing required ZIP64 extra field')
}

/**
 * Hardened streaming ZIP / ZIP64 reader.
 *
 * Parses and validates the Central Directory and every Local File Header before
 * exposing entries, rejecting traversal, absolute paths, symlinks, encrypted
 * entries, unsupported methods, duplicate case-colliding names, overlapping
 * entry extents, and resource-bound violations.
 */
export class ZipArchiveReader {
  private readonly handle: FileHandle
  private readonly limits: ZipReadLimits
  private readonly entriesList: ZipArchiveEntry[]
  private readonly entryMap: Map<string, ZipArchiveEntry>
  private totalExtractedBytes = 0
  private closed = false

  private constructor(handle: FileHandle, limits: ZipReadLimits, entriesList: ZipArchiveEntry[]) {
    this.handle = handle
    this.limits = limits
    this.entriesList = entriesList
    this.entryMap = new Map(entriesList.map((entry) => [entry.name, entry]))
  }

  static async open(
    archivePath: string,
    limitsOverride?: Partial<ZipReadLimits>,
  ): Promise<ZipArchiveReader> {
    const limits: ZipReadLimits = { ...DEFAULT_ZIP_READ_LIMITS, ...limitsOverride }
    const handle = await open(archivePath, 'r')
    try {
      const stats = await handle.stat()
      if (!stats.isFile()) {
        throw new Error('Selected archive is not a regular file')
      }
      const fileSize = stats.size
      if (fileSize < 22) {
        throw new Error('File is not a valid ZIP archive')
      }

      // Scan tail for End of Central Directory record
      const tailLen = Math.min(fileSize, MAX_EOCD_COMMENT + 22)
      const tailOffset = fileSize - tailLen
      const tail = await readExact(handle, tailOffset, tailLen)

      let eocdRelPos = -1
      for (let i = tailLen - 22; i >= 0; i -= 1) {
        if (tail.readUInt32LE(i) !== SIG_EOCD) continue
        const commentLen = tail.readUInt16LE(i + 20)
        if (i + 22 + commentLen === tailLen) {
          eocdRelPos = i
          break
        }
      }
      if (eocdRelPos < 0) {
        throw new Error('File is not a valid ZIP archive (missing end of central directory)')
      }

      const eocdAbsPos = tailOffset + eocdRelPos
      const diskNumber = tail.readUInt16LE(eocdRelPos + 4)
      const cdStartDisk = tail.readUInt16LE(eocdRelPos + 6)
      if (diskNumber !== 0 || cdStartDisk !== 0) {
        throw new Error('Multi-disk ZIP archives are not supported')
      }

      let entryCount = BigInt(tail.readUInt16LE(eocdRelPos + 10))
      let cdSize = BigInt(tail.readUInt32LE(eocdRelPos + 12))
      let cdOffset = BigInt(tail.readUInt32LE(eocdRelPos + 16))
      const entriesOnDisk = BigInt(tail.readUInt16LE(eocdRelPos + 8))

      const needsZip64Locator =
        entryCount === BigInt(MAX_UINT16) ||
        entriesOnDisk === BigInt(MAX_UINT16) ||
        cdSize === BigInt(MAX_UINT32) ||
        cdOffset === BigInt(MAX_UINT32)

      if (eocdAbsPos >= 20) {
        const maybeLocator = await readExact(handle, eocdAbsPos - 20, 20)
        if (maybeLocator.readUInt32LE(0) === SIG_ZIP64_EOCD_LOCATOR) {
          const z64Disk = maybeLocator.readUInt32LE(4)
          const z64Offset = toSafeNumber(maybeLocator.readBigUInt64LE(8), 'ZIP64 EOCD offset')
          const totalDisks = maybeLocator.readUInt32LE(16)
          if (z64Disk !== 0 || totalDisks > 1) {
            throw new Error('Multi-disk ZIP64 archives are not supported')
          }
          if (z64Offset < 0 || z64Offset + 56 > eocdAbsPos - 20) {
            throw new Error('Invalid ZIP64 end of central directory offset')
          }
          const z64 = await readExact(handle, z64Offset, 56)
          if (z64.readUInt32LE(0) !== SIG_ZIP64_EOCD) {
            throw new Error('Invalid ZIP64 end of central directory signature')
          }
          const z64DiskNum = z64.readUInt32LE(16)
          const z64CdDisk = z64.readUInt32LE(20)
          if (z64DiskNum !== 0 || z64CdDisk !== 0) {
            throw new Error('Multi-disk ZIP64 archives are not supported')
          }
          entryCount = z64.readBigUInt64LE(32)
          cdSize = z64.readBigUInt64LE(40)
          cdOffset = z64.readBigUInt64LE(48)
        } else if (needsZip64Locator) {
          throw new Error('Invalid ZIP64 archive (missing ZIP64 locator)')
        }
      } else if (needsZip64Locator) {
        throw new Error('Invalid ZIP64 archive')
      }

      const entryCountNum = toSafeNumber(entryCount, 'entry count')
      const cdSizeNum = toSafeNumber(cdSize, 'central directory size')
      const cdOffsetNum = toSafeNumber(cdOffset, 'central directory offset')

      if (entryCountNum > limits.maxEntries) {
        throw new Error(`Archive exceeds maximum allowed entry count (${limits.maxEntries})`)
      }
      if (cdSizeNum > limits.maxCentralDirectoryBytes) {
        throw new Error('Archive central directory exceeds maximum allowed size')
      }
      if (cdOffsetNum < 0 || cdOffsetNum + cdSizeNum > eocdAbsPos) {
        throw new Error('Archive central directory bounds are invalid')
      }

      const cdBuf =
        cdSizeNum > 0 ? await readExact(handle, cdOffsetNum, cdSizeNum) : Buffer.alloc(0)
      const entries: ZipArchiveEntry[] = []
      const seenLowerNames = new Set<string>()
      let declaredTotalUncompressed = 0
      let cursor = 0

      for (let i = 0; i < entryCountNum; i += 1) {
        if (cursor + 46 > cdBuf.length) {
          throw new Error('Archive central directory is truncated')
        }
        if (cdBuf.readUInt32LE(cursor) !== SIG_CENTRAL_DIR_HEADER) {
          throw new Error('Archive central directory entry has an invalid signature')
        }

        const versionMadeBy = cdBuf.readUInt16LE(cursor + 4)
        const gpbf = cdBuf.readUInt16LE(cursor + 8)
        const method = cdBuf.readUInt16LE(cursor + 10)
        const entryCrc = cdBuf.readUInt32LE(cursor + 16)
        const comp32 = cdBuf.readUInt32LE(cursor + 20)
        const uncomp32 = cdBuf.readUInt32LE(cursor + 24)
        const nameLen = cdBuf.readUInt16LE(cursor + 28)
        const extraLen = cdBuf.readUInt16LE(cursor + 30)
        const commentLen = cdBuf.readUInt16LE(cursor + 32)
        const entryDisk = cdBuf.readUInt16LE(cursor + 34)
        const externalAttrs = cdBuf.readUInt32LE(cursor + 38)
        const localOffset32 = cdBuf.readUInt32LE(cursor + 42)

        const entryEnd = cursor + 46 + nameLen + extraLen + commentLen
        if (entryEnd > cdBuf.length) {
          throw new Error('Archive central directory entry is truncated')
        }

        if (entryDisk !== 0) {
          throw new Error('Multi-disk ZIP entries are not supported')
        }
        if ((gpbf & GPBF_ENCRYPTED) !== 0) {
          throw new Error('Encrypted ZIP archives are not supported')
        }
        if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
          throw new Error(`Unsupported ZIP compression method (${method})`)
        }

        // Reject Unix symlinks and special non-regular/non-directory file modes
        if (versionMadeBy >> 8 === 3) {
          const unixType = (externalAttrs >>> 16) & 0o170000
          if (unixType !== 0 && unixType !== 0o100000 && unixType !== 0o040000) {
            throw new Error('Archive contains unsafe symbolic link or special file entry')
          }
        }

        const rawName = cdBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8')
        const extra = cdBuf.subarray(cursor + 46 + nameLen, cursor + 46 + nameLen + extraLen)
        cursor = entryEnd

        const nameCheck = validateZipEntryName(rawName)
        if (!nameCheck.ok) {
          throw new Error(nameCheck.error)
        }
        const lowerKey = nameCheck.normalizedName.toLowerCase()
        if (seenLowerNames.has(lowerKey)) {
          throw new Error(`Archive contains duplicate entry "${rawName}"`)
        }
        seenLowerNames.add(lowerKey)

        let compressedSizeBig = BigInt(comp32)
        let uncompressedSizeBig = BigInt(uncomp32)
        let localOffsetBig = BigInt(localOffset32)

        if (comp32 === MAX_UINT32 || uncomp32 === MAX_UINT32 || localOffset32 === MAX_UINT32) {
          const z64 = parseZip64ExtraField(
            extra,
            uncomp32 === MAX_UINT32,
            comp32 === MAX_UINT32,
            localOffset32 === MAX_UINT32,
          )
          if (z64.uncompressedSize !== undefined) uncompressedSizeBig = z64.uncompressedSize
          if (z64.compressedSize !== undefined) compressedSizeBig = z64.compressedSize
          if (z64.localHeaderOffset !== undefined) localOffsetBig = z64.localHeaderOffset
        }

        const compressedSize = toSafeNumber(compressedSizeBig, 'compressed size')
        const uncompressedSize = toSafeNumber(uncompressedSizeBig, 'uncompressed size')
        const localHeaderOffset = toSafeNumber(localOffsetBig, 'local header offset')

        if (nameCheck.isDirectory && uncompressedSize !== 0) {
          throw new Error(`Archive directory entry "${rawName}" cannot contain file data`)
        }
        if (uncompressedSize > limits.maxSingleEntryBytes) {
          throw new Error(`Archive entry "${rawName}" exceeds maximum allowed file size`)
        }
        declaredTotalUncompressed += uncompressedSize
        if (declaredTotalUncompressed > limits.maxTotalUncompressedBytes) {
          throw new Error('Archive exceeds maximum allowed total extracted size')
        }

        // Verify Local File Header matches Central Directory metadata
        if (localHeaderOffset < 0 || localHeaderOffset + 30 > cdOffsetNum) {
          throw new Error(`Archive entry "${rawName}" has an invalid local header offset`)
        }
        const lfh = await readExact(handle, localHeaderOffset, 30)
        if (lfh.readUInt32LE(0) !== SIG_LOCAL_FILE_HEADER) {
          throw new Error(`Archive entry "${rawName}" has a corrupt local file header`)
        }
        const lfhGpbf = lfh.readUInt16LE(6)
        const lfhMethod = lfh.readUInt16LE(8)
        const lfhCrc = lfh.readUInt32LE(14)
        const lfhComp = lfh.readUInt32LE(18)
        const lfhUncomp = lfh.readUInt32LE(22)
        const lfhNameLen = lfh.readUInt16LE(26)
        const lfhExtraLen = lfh.readUInt16LE(28)

        if ((lfhGpbf & GPBF_ENCRYPTED) !== 0) {
          throw new Error('Encrypted ZIP archives are not supported')
        }
        if (lfhMethod !== method) {
          throw new Error(`Archive entry "${rawName}" has mismatched compression metadata`)
        }

        const dataOffset = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen
        if (dataOffset > cdOffsetNum || dataOffset + compressedSize > cdOffsetNum) {
          throw new Error(`Archive entry "${rawName}" payload exceeds archive bounds`)
        }

        const lfhName = (await readExact(handle, localHeaderOffset + 30, lfhNameLen)).toString(
          'utf8',
        )
        if (lfhName !== rawName) {
          throw new Error(`Archive entry "${rawName}" has mismatched local header filename`)
        }

        if ((lfhGpbf & GPBF_DATA_DESCRIPTOR) === 0) {
          if (lfhCrc !== entryCrc) {
            throw new Error(`Archive entry "${rawName}" has mismatched CRC header`)
          }
          if (lfhComp !== MAX_UINT32 && lfhComp !== compressedSize) {
            throw new Error(`Archive entry "${rawName}" has mismatched compressed size header`)
          }
          if (lfhUncomp !== MAX_UINT32 && lfhUncomp !== uncompressedSize) {
            throw new Error(`Archive entry "${rawName}" has mismatched uncompressed size header`)
          }
        }

        entries.push({
          name: nameCheck.normalizedName,
          isDirectory: nameCheck.isDirectory,
          compressionMethod: method,
          crc32: entryCrc,
          compressedSize,
          uncompressedSize,
          localHeaderOffset,
          dataOffset,
        })
      }

      // Reject overlapping data ranges (blocks overlapping-entry zip bombs)
      const dataExtents = entries
        .filter((entry) => entry.compressedSize > 0)
        .map((entry) => ({
          name: entry.name,
          start: entry.dataOffset,
          end: entry.dataOffset + entry.compressedSize,
        }))
        .sort((a, b) => a.start - b.start)

      for (let i = 1; i < dataExtents.length; i += 1) {
        if (dataExtents[i].start < dataExtents[i - 1].end) {
          throw new Error('Archive contains overlapping file entries')
        }
      }

      return new ZipArchiveReader(handle, limits, entries)
    } catch (error) {
      await handle.close().catch(() => undefined)
      throw error
    }
  }

  listEntries(): readonly ZipArchiveEntry[] {
    return this.entriesList
  }

  getEntry(name: string): ZipArchiveEntry | undefined {
    return this.entryMap.get(name)
  }

  private createEntryCompressedStream(entry: ZipArchiveEntry): Readable {
    let remaining = entry.compressedSize
    let position = entry.dataOffset
    const handle = this.handle

    return new Readable({
      read(size) {
        if (remaining <= 0) {
          this.push(null)
          return
        }
        const toRead = Math.min(remaining, Math.max(CHUNK_SIZE, size))
        const buf = Buffer.allocUnsafe(toRead)
        handle
          .read(buf, 0, toRead, position)
          .then(({ bytesRead }) => {
            if (bytesRead === 0) {
              this.destroy(new Error(`Unexpected end of archive while reading "${entry.name}"`))
              return
            }
            position += bytesRead
            remaining -= bytesRead
            this.push(bytesRead === toRead ? buf : buf.subarray(0, bytesRead))
          })
          .catch((error) => {
            this.destroy(error instanceof Error ? error : new Error(String(error)))
          })
      },
    })
  }

  /**
   * Stream a single archive entry into `destination` while enforcing live
   * decompressed byte bounds and verifying CRC-32 checksum.
   */
  async extractEntryToStream(
    entry: ZipArchiveEntry,
    destination: Writable,
    options?: {
      maxEntryBytes?: number
      onChunk?: (chunk: Buffer) => void
    },
  ): Promise<{ bytesWritten: number; crc32: number }> {
    if (this.closed) throw new Error('ZIP reader is closed')
    if (entry.isDirectory) {
      throw new Error(`Cannot extract directory entry "${entry.name}" as file`)
    }

    const maxEntryBytes = Math.min(
      options?.maxEntryBytes ?? this.limits.maxSingleEntryBytes,
      this.limits.maxSingleEntryBytes,
    )
    let entryBytes = 0
    let runningCrc = 0

    const verifier = new Transform({
      transform: (chunk: Buffer, _encoding, callback) => {
        entryBytes += chunk.length
        this.totalExtractedBytes += chunk.length
        if (entryBytes > entry.uncompressedSize) {
          callback(
            new Error(`Archive entry "${entry.name}" decompressed larger than declared size`),
          )
          return
        }
        if (entryBytes > maxEntryBytes) {
          callback(new Error(`Archive entry "${entry.name}" exceeds maximum allowed file size`))
          return
        }
        if (this.totalExtractedBytes > this.limits.maxTotalUncompressedBytes) {
          callback(new Error('Archive exceeds maximum allowed total extracted size'))
          return
        }
        runningCrc = crc32(chunk, runningCrc) >>> 0
        options?.onChunk?.(chunk)
        callback(null, chunk)
      },
    })

    const source = this.createEntryCompressedStream(entry)
    if (entry.compressionMethod === METHOD_DEFLATE) {
      await pipeline(source, createInflateRaw(), verifier, destination)
    } else {
      await pipeline(source, verifier, destination)
    }

    if (entryBytes !== entry.uncompressedSize) {
      throw new Error(`Archive entry "${entry.name}" is truncated or corrupt`)
    }
    if (runningCrc !== entry.crc32 >>> 0) {
      throw new Error(`Archive entry "${entry.name}" failed CRC integrity check`)
    }

    return { bytesWritten: entryBytes, crc32: runningCrc }
  }

  /** Read a small bounded entry (such as `manifest.json`) into a `Buffer`. */
  async readEntryBuffer(entry: ZipArchiveEntry, maxBytes: number): Promise<Buffer> {
    if (entry.uncompressedSize > maxBytes) {
      throw new Error(`Archive entry "${entry.name}" exceeds maximum allowed size`)
    }
    const chunks: Buffer[] = []
    let total = 0
    const sink = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        total += chunk.length
        if (total > maxBytes) {
          callback(new Error(`Archive entry "${entry.name}" exceeds maximum allowed size`))
          return
        }
        chunks.push(Buffer.from(chunk))
        callback()
      },
    })
    await this.extractEntryToStream(entry, sink, { maxEntryBytes: maxBytes })
    return Buffer.concat(chunks, total)
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.handle.close().catch(() => undefined)
  }
}
