import { BANK_PROVIDER_TYPE, FEATURES } from '@bt/shared/types';
import { recordArrayIds, recordId } from '@common/lib/zod/custom-types';
import { LockedError } from '@js/errors';
import { getConnectionDetails } from '@services/bank-data-providers/connection/get-connection-details';
import {
  countUnfinishedMonobankJobsForUser,
  refreshMonobankBundleDiscovery,
} from '@services/bank-data-providers/monobank/transaction-sync-queue';
import { queueConnectionSync } from '@services/bank-data-providers/sync/sync-manager';
import { getMultipleAccountsSyncStatus, SyncStatus } from '@services/bank-data-providers/sync/sync-status-tracker';
import { withLock } from '@services/common/lock';

import { defineTool } from '../define-tool';

const SYNC_IN_PROGRESS = 'This connection is already syncing. Check get_bank_sync_status for progress.';

export const syncBankConnectionTool = defineTool({
  name: 'sync_bank_connection',
  toolset: 'imports',
  access: 'write',
  feature: FEATURES.bank_providers,
  description:
    'Request a background sync for the active accounts of one bank connection. Returns { connectionId, totalAccounts, status }. totalAccounts counts eligible accounts. Known queued or running syncs are refused. requested does not guarantee a new job. not_queued means no eligible accounts. Poll get_bank_sync_status and match accounts by ID from list_bank_connections(connectionId).',
  input: {
    connectionId: recordId().describe('ID of the single bank connection to sync, from list_bank_connections.'),
  },
  run: async ({ userId, args }) => {
    const requestSync = withLock(`mcp:bank-sync:${userId}:${args.connectionId.toLowerCase()}`, async () => {
      const connection = await getConnectionDetails({ userId, connectionId: args.connectionId });
      if (!connection.isActive || connection.consent?.isExpired) {
        throw new Error('Reconnect this bank in the app before syncing.');
      }

      const { supportsManualSync, minSyncInterval } = connection.provider.features;
      if (!supportsManualSync) throw new Error('This provider does not support manual sync.');
      const accountIds = recordArrayIds().parse(connection.accounts.map((account) => account.id));
      const statuses = await getMultipleAccountsSyncStatus(accountIds);
      let lastAttempt = connection.lastSyncAt ? Date.parse(connection.lastSyncAt) : 0;
      for (const { status, completedAt } of statuses) {
        if (status === SyncStatus.QUEUED || status === SyncStatus.SYNCING) throw new Error(SYNC_IN_PROGRESS);
        // Providers can finish an account before updating the connection, or skip the update on failure.
        if (completedAt && (status === SyncStatus.COMPLETED || status === SyncStatus.FAILED)) {
          lastAttempt = Math.max(lastAttempt, Date.parse(completedAt));
        }
      }
      if (minSyncInterval && lastAttempt + minSyncInterval > Date.now()) {
        const nextSync = new Date(lastAttempt + minSyncInterval).toISOString();
        throw new Error(`Wait until ${nextSync} before syncing this connection again.`);
      }

      // Use the stored UUID so different input casing produces the same queue job ID.
      const connectionId = recordId().parse(connection.id);
      // Monobank batches can still be delayed after the account sync job finishes.
      if (connection.providerType === BANK_PROVIDER_TYPE.MONOBANK) {
        await refreshMonobankBundleDiscovery();
        if (await countUnfinishedMonobankJobsForUser({ userId, connectionId })) {
          throw new Error(SYNC_IN_PROGRESS);
        }
      }

      const { totalAccounts } = await queueConnectionSync({ userId, connectionId });
      return { connectionId, totalAccounts, status: totalAccounts ? 'requested' : 'not_queued' };
    });

    try {
      return await requestSync();
    } catch (error) {
      if (error instanceof LockedError) throw new Error(SYNC_IN_PROGRESS, { cause: error });
      throw error;
    }
  },
});
