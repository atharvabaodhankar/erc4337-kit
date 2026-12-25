import { useState, useCallback } from 'react'
import { encodeFunctionData } from 'viem'
import { useERC4337 } from '../providers/ChainProvider.jsx'
import { parseAAError } from '../utils/errors.js'
import { sendAndConfirm, revertedError, extractRecordId } from '../utils/userOperation.js'

/**
 * useStoreOnChain
 *
 * Generic hook to call any write function on any contract
 * via ERC-4337 gasless UserOperation.
 *
 * @param {object} params
 * @param {object} params.smartAccountClient  — from useSmartAccount()
 * @param {string} params.contractAddress     — deployed contract address
 * @param {array}  params.abi                 — contract ABI (just the functions you need)
 * @param {string} params.functionName        — which function to call
 *
 * @returns {object} {
 *   submit(args),   ← call this with your function arguments as an array
 *   txHash,
 *   recordId,       ← ID from the contract's RecordStored event (or its first indexed event argument)
 *   isLoading,
 *   isSuccess,
 *   error,
 *   reset
 * }
 *
 * @example
 * const { submit, txHash, isLoading } = useStoreOnChain({
 *   smartAccountClient,
 *   contractAddress: '0x...',
 *   abi: incidentABI,
 *   functionName: 'storeRecord',
 * })
 *
 * // In your handler:
 * await submit([dataHash])
 */
export function useStoreOnChain(params = {}) {
  const context = useERC4337()
  const smartAccountClient = params?.smartAccountClient ?? context?.smartAccount?.smartAccountClient
  const contractAddress = params?.contractAddress
  const abi = params?.abi
  const functionName = params?.functionName

  const [txHash, setTxHash] = useState(null)
  const [recordId, setRecordId] = useState(null)
  const [isLoading, setIsLoading] = useState(false)
  const [isSuccess, setIsSuccess] = useState(false)
  const [error, setError] = useState(null)

  const submit = useCallback(
    async (args = []) => {
      // Guard: smartAccountClient must exist (user must be logged in)
      if (!smartAccountClient) {
        setError('Smart account not initialized. Make sure user is logged in.')
        return null
      }

      setIsLoading(true)
      setIsSuccess(false)
      setError(null)
      setTxHash(null)
      setRecordId(null)

      try {
        // Encode contract function arguments into standard EVM calldata
        console.log('[erc4337-kit] 1. Encoding contract function calldata...')
        const calldata = encodeFunctionData({
          abi,
          functionName,
          args,
        })

        // Submit the gasless UserOperation and read the outcome from its own receipt.
        console.log('[erc4337-kit] 2. Submitting UserOperation (gas estimate, sponsorship & Privy signature)...')
        const result = await sendAndConfirm(
          smartAccountClient,
          [{ to: contractAddress, data: calldata, value: 0n }],
          (userOpHash) => console.log('[erc4337-kit] 3. UserOperation accepted, awaiting confirmation:', userOpHash)
        )

        setTxHash(result.txHash)

        if (!result.success) throw revertedError(result.userOpReceipt)

        console.log('[erc4337-kit] 4. Confirmed on-chain! Tx Hash:', result.txHash)

        setRecordId(extractRecordId(result.userOpReceipt.logs, contractAddress))
        setIsSuccess(true)

        return result.txHash

      } catch (err) {
        const structured = parseAAError(err)
        setError(structured.message)
        console.error('[erc4337-kit] Transaction failed:', err)
        return null
      } finally {
        setIsLoading(false)
      }
    },
    [smartAccountClient, contractAddress, abi, functionName]
  )

  const reset = useCallback(() => {
    setTxHash(null)
    setRecordId(null)
    setIsLoading(false)
    setIsSuccess(false)
    setError(null)
  }, [])

  return {
    submit,
    txHash,
    recordId,
    isLoading,
    isSuccess,
    error,
    reset,
  }
}
