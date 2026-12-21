import { BadRequestException } from '@nestjs/common';

export interface ArchiveLimits {
  maxCompressedBytes: number;
  maxExpandedBytes: number;
  maxEntries: number;
  maxExpansionRatio: number;
}

export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
  maxCompressedBytes: 10 * 1024 * 1024,
  maxExpandedBytes: 100 * 1024 * 1024,
  maxEntries: 1000,
  maxExpansionRatio: 100,
};

export interface ArchiveEntry {
  name: string;
  compressedSize: number;
  expandedSize: number;
}

export interface ArchiveInspection {
  compressedBytes: number;
  expandedBytes: number;
  entryCount: number;
  expansionRatio: number;
}

/**
 * Validates archive metadata before any entry is decompressed, processed or
 * persisted. Throws a safe BadRequestException when a limit is exceeded.
 */
export function assertArchiveWithinLimits(
  entries: ArchiveEntry[],
  compressedBytes: number,
  limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS,
): ArchiveInspection {
  if (compressedBytes > limits.maxCompressedBytes) {
    throw new BadRequestException('Archive exceeds maximum compressed size');
  }

  if (entries.length > limits.maxEntries) {
    throw new BadRequestException('Archive exceeds maximum entry count');
  }

  let expandedBytes = 0;
  for (const entry of entries) {
    if (entry.expandedSize < 0 || entry.compressedSize < 0) {
      throw new BadRequestException('Archive contains invalid entry sizes');
    }
    expandedBytes += entry.expandedSize;
    if (expandedBytes > limits.maxExpandedBytes) {
      throw new BadRequestException('Archive exceeds maximum expanded size');
    }
  }

  const expansionRatio =
    compressedBytes > 0 ? expandedBytes / compressedBytes : expandedBytes;
  if (expansionRatio > limits.maxExpansionRatio) {
    throw new BadRequestException('Archive exceeds maximum expansion ratio');
  }

  return {
    compressedBytes,
    expandedBytes,
    entryCount: entries.length,
    expansionRatio,
  };
}
