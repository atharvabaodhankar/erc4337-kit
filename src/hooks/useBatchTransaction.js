import { useState, useCallback } from 'react'
import { encodeFunctionData } from 'viem'
import { useERC4337 } from '../providers/ChainProvider.jsx'
import { parseAAError } from '../utils/errors.js'
import { sendAndConfirm, revertedError } from '../utils/userOperation.js'

/**
 * useBatchTransaction
 *
 * Sends multiple contract calls in a SINGLE ERC-4337 UserOperation.
 * This is one of the core advantages of smart accounts — atomic multi-call
 * with a single signature, single gas payment, and single bundler submission.
 *
 * @param {object} params
 * @param {object} params.smartAccountClient  — from useSmartAccount()
 *
 * @returns {object} {
 *   send(txArray),  ← send an array of transactions as one UserOp
 *   pending,
 *   confirmed,
 *   failed,
 *   userOpHash,     ← set as soon as the bundler accepts the UserOp
 *   txHash,         ← set once it is mined
 *   receipt,        ← receipt of the transaction that carried the UserOp
 *   userOpReceipt,  ← the UserOp's own receipt (success, actualGasCost, logs)
 *   error,
 *   reset
 * }
 *
 * @example
 * const batch = useBatchTransaction({ smartAccountClient })
 *
 * await batch.send([
 *   {
 *     to: contractA,
 *     abi: abiA,
 *     functionName: 'approve',
 *     args: [spender, amount]
 *   },
 *   {
 *     to: contractB,
 *     abi: abiB,
 *     functionName: 'deposit',
 *     args: [amount]
 *   }
 * ])
 *
 * // Both calls go in a single UserOperation — one signature, one gas sponsorship
 */
export function useBatchTransaction(params = {}) {
  const context = useERC4337()
  const smartAccountClient = params?.smartAccountClient ?? context?.smartAccount?.smartAccountClient

  const [pending, setPending]       = useState(false)
  const [confirmed, setConfirmed]   = useState(false)
  const [failed, setFailed]         = useState(false)
  const [userOpHash, setUserOpHash] = useState(null)
  const [txHash, setTxHash]         = useState(null)
  const [receipt, setReceipt]       = useState(null)
  const [userOpReceipt, setUserOpReceipt] = useState(null)
  const [error, setError]           = useState(null)

  /**
   * send
   *
   * @param {Array<object>} transactions — array of tx objects:
   *   {
   *     to:           string    — target contract address
   *     abi?:         array     — contract ABI (if calling a function)
   *     functionName?: string   — function to call
   *     args?:        array     — function arguments (default [])
   *     value?:       bigint    — native token value (default 0n)
   *     data?:        string    — raw calldata (alternative to abi/functionName/args)
   *   }
   *
   * @returns {string|null} txHash on success, null on failure
   */
  const send = useCallback(
    async (transactions = []) => {
      if (!smartAccountClient) {
        setError('Smart account not initialized. Make sure user is logged in.')
        setFailed(true)
        return null
      }

      if (!transactions.length) {
        setError('No transactions provided to batch.')
        setFailed(true)
        return null
      }

      // Reset state
      setPending(true)
      setConfirmed(false)
      setFailed(false)
      setError(null)
      setUserOpHash(null)
      setTxHash(null)
      setReceipt(null)
      setUserOpReceipt(null)

      try {
        // Build calldata for each transaction
        const calls = transactions.map(({ to, abi, functionName, args = [], value = 0n, data }) => {
          let calldata = data ?? '0x'
          if (!data && abi && functionName) {
            calldata = encodeFunctionData({ abi, functionName, args })
          }
          return { to, data: calldata, value }
        })

        // All calls go in one UserOperation via the account's executeBatch:
        // one signature, one gas estimate, one bundler submission.
        // Submit it and read the outcome from its own receipt.
        const result = await sendAndConfirm(smartAccountClient, calls, setUserOpHash)

        setTxHash(result.txHash)
        setReceipt(result.receipt)
        setUserOpReceipt(result.userOpReceipt)

        if (!result.success) throw revertedError(result.userOpReceipt)

        setConfirmed(true)

        return result.txHash

      } catch (err) {
        const structured = parseAAError(err)
        setError(structured.message)
        setFailed(true)
        console.error('[erc4337-kit] useBatchTransaction failed:', err)
        return null
      } finally {
        setPending(false)
      }
    },
    [smartAccountClient]
  )

  const reset = useCallback(() => {
    setPending(false)
    setConfirmed(false)
    setFailed(false)
    setUserOpHash(null)
    setTxHash(null)
    setReceipt(null)
    setUserOpReceipt(null)
    setError(null)
  }, [])

  return {
    send,
    pending,
    confirmed,
    failed,
    userOpHash,
    txHash,
    receipt,
    userOpReceipt,
    error,
    reset,
  }
}
