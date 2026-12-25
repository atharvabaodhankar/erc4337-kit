import { toEventSelector } from 'viem'
import { AA_ERROR_CODES, ERC4337Error } from './errors.js'

// BaseStorage.sol's RecordStored event — its first indexed argument is the record ID
const RECORD_STORED_TOPIC = toEventSelector('RecordStored(bytes32,bytes32,address,uint256)')

/**
 * sendAndConfirm (internal)
 *
 * Submits calls as one UserOperation and waits for the bundler's receipt.
 *
 * A UserOperation has its own hash and its own success flag. The transaction
 * that carries it is EntryPoint.handleOps(), which succeeds even when the
 * user's call inside it reverts. So the outcome must be read from the
 * UserOperation receipt, never from the transaction's status.
 *
 * @param {object}   client    — SmartAccountClient
 * @param {Array}    calls     — [{ to, data, value }]
 * @param {Function} [onSent]  — called with the userOpHash once the bundler accepts it
 *
 * @returns {Promise<{ success, userOpHash, txHash, receipt, userOpReceipt }>}
 */
export async function sendAndConfirm(client, calls, onSent) {
  const userOpHash = await client.sendUserOperation({ calls })
  onSent?.(userOpHash)

  const userOpReceipt = await client.waitForUserOperationReceipt({ hash: userOpHash })

  return {
    success: userOpReceipt.success,
    userOpHash,
    txHash: userOpReceipt.receipt.transactionHash,
    receipt: userOpReceipt.receipt,
    userOpReceipt,
  }
}

/**
 * revertedError (internal)
 *
 * Structured error for a UserOperation that was mined but whose call reverted.
 */
export function revertedError(userOpReceipt) {
  return new ERC4337Error({ ...AA_ERROR_CODES.REVERTED, raw: userOpReceipt })
}

/**
 * extractRecordId (internal)
 *
 * Finds the record ID among the logs of one UserOperation. Only logs emitted by
 * `contractAddress` count: the EntryPoint, account factory and paymaster log too.
 * Prefers RecordStored, then falls back to the contract's first indexed argument.
 */
export function extractRecordId(logs, contractAddress) {
  const own = (logs ?? []).filter(
    (log) => log.address?.toLowerCase() === contractAddress?.toLowerCase() && log.topics?.length > 1
  )
  const log = own.find((l) => l.topics[0] === RECORD_STORED_TOPIC) ?? own[0]
  return log?.topics[1] ?? null
}
