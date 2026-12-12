import type { SchemaMigrationRun } from '../v2-types';
import { CURRENT_SCHEMA_VERSION, DB_NAME, db, type LightNovelStudioDatabase } from '../database/db';
import type { BackupDownload } from './backup-service';

export interface DatabaseBackupV1 {
  format: 'lightnovel-studio-database';
  formatVersion: 1;
  schemaVersion: number;
  physicalVersion: number;
  exportedAt: string;
  stores: Record<string, {
    keyPath: string | string[] | null;
    autoIncrement: boolean;
    indexes: { name: string; keyPath: string | string[]; multiEntry: boolean; unique: boolean }[];
    rows: { key: IDBValidKey; value: unknown }[];
  }>;
  counts: Record<string, number>;
}

export interface MigrationInitializationResult {
  status: 'current' | 'created' | 'upgraded';
  fromSchemaVersion: number;
  toSchemaVersion: number;
  backupFilename?: string;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 请求失败。'));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB 事务失败。'));
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB 事务已回滚。'));
  });
}

function schemaVersionFromPhysical(version: number): number {
  return version >= 10 && version % 10 === 0 ? version / 10 : version;
}

async function findPhysicalVersion(name: string): Promise<number> {
  if (typeof indexedDB.databases === 'function') {
    const databases = await indexedDB.databases();
    return databases.find(item => item.name === name)?.version ?? 0;
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onupgradeneeded = () => {
      request.transaction?.abort();
      resolve(0);
    };
    request.onsuccess = () => {
      const version = request.result.version;
      request.result.close();
      resolve(version);
    };
    request.onerror = () => {
      if (request.error?.name === 'AbortError') resolve(0);
      else reject(request.error ?? new Error('无法检测数据库版本。'));
    };
  });
}

async function openRaw(name: string): Promise<IDBDatabase> {
  const request = indexedDB.open(name);
  const database = await requestResult(request);
  database.onversionchange = () => database.close();
  return database;
}

async function exportRawDatabase(name: string, schemaVersion: number, physicalVersion: number): Promise<DatabaseBackupV1> {
  const database = await openRaw(name);
  try {
    const names = Array.from(database.objectStoreNames);
    const stores: DatabaseBackupV1['stores'] = {};
    if (names.length) {
      const transaction = database.transaction(names, 'readonly');
      await Promise.all(names.map(async storeName => {
        const store = transaction.objectStore(storeName);
        const [values, keys] = await Promise.all([
          requestResult(store.getAll()),
          requestResult(store.getAllKeys()),
        ]);
        stores[storeName] = {
          keyPath: store.keyPath as string | string[] | null,
          autoIncrement: store.autoIncrement,
          indexes: Array.from(store.indexNames).map(indexName => {
            const index = store.index(indexName);
            return {
              name: index.name,
              keyPath: index.keyPath as string | string[],
              multiEntry: index.multiEntry,
              unique: index.unique,
            };
          }),
          rows: values.map((value, index) => ({ key: keys[index], value })),
        };
      }));
      await transactionDone(transaction);
    }
    return {
      format: 'lightnovel-studio-database',
      formatVersion: 1,
      schemaVersion,
      physicalVersion,
      exportedAt: new Date().toISOString(),
      stores,
      counts: Object.fromEntries(Object.entries(stores).map(([key, store]) => [key, store.rows.length])),
    };
  } finally {
    database.close();
  }
}

function validateDatabaseBackup(value: unknown): DatabaseBackupV1 {
  if (!value || typeof value !== 'object') throw new Error('数据库备份格式无效。');
  const backup = value as Partial<DatabaseBackupV1>;
  if (backup.format !== 'lightnovel-studio-database' || backup.formatVersion !== 1
    || !Number.isInteger(backup.schemaVersion) || !Number.isInteger(backup.physicalVersion)
    || (backup.physicalVersion ?? 0) <= 0
    || (backup.schemaVersion ?? 0) < 1 || (backup.schemaVersion ?? 0) > CURRENT_SCHEMA_VERSION
    || typeof backup.exportedAt !== 'string' || !backup.stores || !backup.counts) {
    throw new Error('数据库备份格式或版本无效。');
  }
  if (schemaVersionFromPhysical(backup.physicalVersion!) !== backup.schemaVersion) {
    throw new Error('数据库备份的物理版本与 schemaVersion 不一致。');
  }
  const required = ['documentVersions', 'schemaMigrations'];
  if ((backup.schemaVersion ?? 0) >= 2) required.push('projects', 'volumes', 'chapters', 'scenes', 'entities');
  if ((backup.schemaVersion ?? 0) >= 3) required.push(
    'canonFacts', 'storyEvents', 'characterStates', 'characterKnowledge', 'relationships',
    'relationshipEvents', 'plotThreads', 'memorySources', 'aiCandidates', 'memoryProposals',
    'memoryConflicts',
  );
  if ((backup.schemaVersion ?? 0) >= 4) required.push('editionRevisions', 'syncBases');
  if (required.some(name => !Object.prototype.hasOwnProperty.call(backup.stores, name))) {
    throw new Error('数据库备份缺少当前 schema 必需的对象仓库。');
  }
  const countKeys = Object.keys(backup.counts).sort();
  const storeKeys = Object.keys(backup.stores).sort();
  if (countKeys.length !== storeKeys.length || countKeys.some((key, index) => key !== storeKeys[index])) {
    throw new Error('数据库备份对象仓库计数键不完整。');
  }
  for (const [name, store] of Object.entries(backup.stores)) {
    const validKeyPath = store?.keyPath === null || typeof store?.keyPath === 'string'
      || (Array.isArray(store?.keyPath) && store.keyPath.every(part => typeof part === 'string' && part.length > 0));
    if (!name || !store || !validKeyPath || typeof store.autoIncrement !== 'boolean'
      || (store.autoIncrement && Array.isArray(store.keyPath))
      || !Array.isArray(store.indexes) || !Array.isArray(store.rows)
      || backup.counts[name] !== store.rows.length) {
      throw new Error(`数据库备份对象仓库 ${name} 的结构或计数无效。`);
    }
    for (const index of store.indexes) {
      const validIndexKey = typeof index.keyPath === 'string'
        || (Array.isArray(index.keyPath) && index.keyPath.every(part => typeof part === 'string' && part.length > 0));
      if (!index.name || !validIndexKey || typeof index.multiEntry !== 'boolean'
        || typeof index.unique !== 'boolean' || (index.multiEntry && Array.isArray(index.keyPath))) {
        throw new Error(`数据库备份对象仓库 ${name} 的索引结构无效。`);
      }
    }
    if (store.rows.some(row => !row
      || !Object.prototype.hasOwnProperty.call(row, 'key')
      || !Object.prototype.hasOwnProperty.call(row, 'value'))) {
      throw new Error(`数据库备份对象仓库 ${name} 含无效记录。`);
    }
  }
  return backup as DatabaseBackupV1;
}

function deleteRawDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('无法清除待恢复数据库。'));
    request.onblocked = () => reject(new Error('数据库仍被其他页面占用，无法恢复。'));
  });
}

async function restoreRawDatabase(name: string, backup: DatabaseBackupV1): Promise<void> {
  await deleteRawDatabase(name);
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, backup.physicalVersion);
    request.onupgradeneeded = () => {
      for (const [storeName, definition] of Object.entries(backup.stores)) {
        const store = request.result.createObjectStore(storeName, {
          keyPath: definition.keyPath,
          autoIncrement: definition.autoIncrement,
        });
        for (const index of definition.indexes) {
          store.createIndex(index.name, index.keyPath, {
            multiEntry: index.multiEntry,
            unique: index.unique,
          });
        }
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('无法重建备份数据库。'));
  });
  try {
    const names = Object.keys(backup.stores);
    if (!names.length) return;
    const transaction = database.transaction(names, 'readwrite');
    for (const [storeName, definition] of Object.entries(backup.stores)) {
      const store = transaction.objectStore(storeName);
      for (const row of definition.rows) {
        if (definition.keyPath === null) store.put(row.value, row.key);
        else store.put(row.value);
      }
    }
    await transactionDone(transaction);
  } finally {
    database.close();
  }
}

async function rawWriteMigration(name: string, run: SchemaMigrationRun): Promise<void> {
  const database = await openRaw(name);
  try {
    if (!database.objectStoreNames.contains('schemaMigrations')) return;
    const transaction = database.transaction('schemaMigrations', 'readwrite');
    transaction.objectStore('schemaMigrations').put(run);
    await transactionDone(transaction);
  } finally {
    database.close();
  }
}

async function defaultMigrationDownload(filename: string, contents: string): Promise<void> {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    throw new Error('升级前无法自动下载数据库备份。');
  }
  const url = URL.createObjectURL(new Blob([contents], { type: 'application/json;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function migrationFilename(schemaVersion: number, exportedAt: string): string {
  const stamp = exportedAt.replace(/[-:]/g, '').replace('T', '_').slice(0, 13);
  return `lns_preupgrade_v${schemaVersion}_${stamp}.json`;
}

async function countCurrentStores(database: LightNovelStudioDatabase): Promise<Record<string, number>> {
  const pairs = await Promise.all(database.tables.map(async table => [table.name, await table.count()] as const));
  return Object.fromEntries(pairs);
}

export class MigrationService {
  private initializing?: Promise<MigrationInitializationResult>;

  constructor(
    readonly database: LightNovelStudioDatabase = db,
    private readonly defaultDownloader: BackupDownload = defaultMigrationDownload,
  ) {}

  initializeDatabase(download: BackupDownload = this.defaultDownloader): Promise<MigrationInitializationResult> {
    if (this.initializing) return this.initializing;
    this.initializing = this.initialize(download).finally(() => { this.initializing = undefined; });
    return this.initializing;
  }

  retry(download?: BackupDownload): Promise<MigrationInitializationResult> {
    this.database.close();
    return this.initializeDatabase(download ?? this.defaultDownloader);
  }

  parseDatabaseBackup(text: string): DatabaseBackupV1 {
    try {
      return validateDatabaseBackup(JSON.parse(text));
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error('数据库备份不是有效 JSON。');
      throw error;
    }
  }

  async restoreDatabaseBackup(
    backup: DatabaseBackupV1,
    download: BackupDownload = this.defaultDownloader,
  ): Promise<void> {
    const validated = validateDatabaseBackup(backup);
    this.database.close();
    const tempName = `${this.database.name}-restore-check-${crypto.randomUUID()}`;
    try {
      await restoreRawDatabase(tempName, validated);
      const checked = await exportRawDatabase(tempName, validated.schemaVersion, validated.physicalVersion);
      for (const [name, count] of Object.entries(validated.counts)) {
        if (checked.counts[name] !== count) throw new Error(`预检后对象仓库 ${name} 的计数不一致。`);
        const expectedSchema = validated.stores[name];
        const actualSchema = checked.stores[name];
        if (JSON.stringify({
          keyPath: actualSchema.keyPath,
          autoIncrement: actualSchema.autoIncrement,
          indexes: actualSchema.indexes,
        }) !== JSON.stringify({
          keyPath: expectedSchema.keyPath,
          autoIncrement: expectedSchema.autoIncrement,
          indexes: expectedSchema.indexes,
        })) throw new Error(`预检后对象仓库 ${name} 的 keyPath 或索引不一致。`);
      }
    } finally {
      await deleteRawDatabase(tempName).catch(() => undefined);
    }

    const currentPhysicalVersion = await findPhysicalVersion(this.database.name);
    const currentBackup = currentPhysicalVersion
      ? await exportRawDatabase(
        this.database.name,
        schemaVersionFromPhysical(currentPhysicalVersion),
        currentPhysicalVersion,
      )
      : undefined;
    if (currentBackup) {
      const filename = `lns_prerestore_${migrationFilename(currentBackup.schemaVersion, currentBackup.exportedAt)}`;
      await download(filename, JSON.stringify(currentBackup, null, 2));
    }

    try {
      await restoreRawDatabase(this.database.name, validated);
    } catch (error) {
      if (currentBackup) {
        try {
          await restoreRawDatabase(this.database.name, currentBackup);
        } catch (rollbackError) {
          throw new Error(`数据库恢复失败，且当前数据库回滚失败。请保留已下载的恢复前备份。恢复错误：${String(error)}；回滚错误：${String(rollbackError)}`);
        }
      }
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(currentBackup
        ? `数据库恢复失败，当前数据库已回滚：${detail}`
        : `数据库恢复失败：${detail}`);
    }
  }

  private async initialize(download: BackupDownload): Promise<MigrationInitializationResult> {
    if (this.database.isOpen()) {
      return { status: 'current', fromSchemaVersion: CURRENT_SCHEMA_VERSION, toSchemaVersion: CURRENT_SCHEMA_VERSION };
    }
    const physicalVersion = await findPhysicalVersion(this.database.name);
    const fromSchemaVersion = schemaVersionFromPhysical(physicalVersion);
    if (physicalVersion === 0) {
      await this.database.open();
      return { status: 'created', fromSchemaVersion: 0, toSchemaVersion: CURRENT_SCHEMA_VERSION };
    }
    if (fromSchemaVersion >= CURRENT_SCHEMA_VERSION) {
      await this.database.open();
      return { status: 'current', fromSchemaVersion, toSchemaVersion: CURRENT_SCHEMA_VERSION };
    }

    const run: SchemaMigrationRun = {
      id: crypto.randomUUID(),
      fromSchemaVersion,
      toSchemaVersion: CURRENT_SCHEMA_VERSION,
      status: 'running',
      startedAt: Date.now(),
    };
    let rawBackup: DatabaseBackupV1;
    let filename = '';
    try {
      rawBackup = await exportRawDatabase(this.database.name, fromSchemaVersion, physicalVersion);
      filename = migrationFilename(fromSchemaVersion, rawBackup.exportedAt);
      await download(filename, JSON.stringify(rawBackup, null, 2));
      run.counts = Object.fromEntries(Object.entries(rawBackup.counts).map(([key, value]) => [`before.${key}`, value]));
      await rawWriteMigration(this.database.name, run);
    } catch (error) {
      run.status = 'blocked';
      run.completedAt = Date.now();
      run.error = error instanceof Error ? error.message : String(error);
      await rawWriteMigration(this.database.name, run).catch(() => undefined);
      throw new Error(`数据库升级已阻止：升级前备份失败。${run.error}`);
    }

    try {
      await this.database.open();
    } catch (error) {
      this.database.close();
      run.status = 'failed';
      run.completedAt = Date.now();
      run.error = error instanceof Error ? error.message : String(error);
      await rawWriteMigration(this.database.name, run).catch(() => undefined);
      throw new Error(`数据库升级失败，升级事务已回滚：${run.error}`);
    }

    try {
      const afterCounts = await countCurrentStores(this.database);
      run.status = 'succeeded';
      run.completedAt = Date.now();
      run.counts = {
        ...(run.counts ?? {}),
        ...Object.fromEntries(Object.entries(afterCounts).map(([key, value]) => [`after.${key}`, value])),
      };
      await this.database.schemaMigrations.put(run);
      return {
        status: 'upgraded',
        fromSchemaVersion,
        toSchemaVersion: CURRENT_SCHEMA_VERSION,
        backupFilename: filename,
      };
    } catch (error) {
      run.status = 'failed';
      run.completedAt = Date.now();
      run.error = error instanceof Error ? error.message : String(error);
      await this.database.schemaMigrations.put(run).catch(() => undefined);
      throw new Error(`数据库结构已升级，但升级后计数校验或日志写入失败：${run.error}。请使用升级前备份核对数据。`);
    }
  }
}

export const migrationService = new MigrationService();
