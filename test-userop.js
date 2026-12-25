// Checks that UserOperation outcomes are read from the UserOp's own receipt.
// Uses a real permissionless client over a fake bundler transport, so viem's
// polling and receipt parsing are exercised. Run with: npm test
import assert from 'node:assert/strict'
import React from 'react'
import ReactDOMServer from 'react-dom/server'
import { custom, publicActions, toHex, pad } from 'viem'
import { createSmartAccountClient } from 'permissionless'
import * as pkg from './dist/index.js'
import { extractRecordId } from './src/utils/userOperation.js'

const USER_OP_HASH = pad('0xaa')
const TX_HASH = pad('0xbb')
const CONTRACT = '0x1111111111111111111111111111111111111111'
const ENTRY_POINT = '0x0000000071727De22E5E9d8BAf0edAc6f37da032'
const RECORD_ID = pad('0x1234')
const RECORD_STORED = '0x' + 'cc'.repeat(32)

const abi = [{ type: 'function', name: 'ping', stateMutability: 'nonpayable', inputs: [], outputs: [] }]
const log = (address, topics) => ({
  address, topics, data: '0x', blockNumber: '0x1', blockHash: pad('0x1'),
  transactionHash: TX_HASH, transactionIndex: '0x0', logIndex: '0x0', removed: false,
})

function fakeClient({ success, callGasLimit = 100_000n, estimateError }) {
  const sent = []
  const client = createSmartAccountClient({
    chain: pkg.polygonAmoy,
    pollingInterval: 5,
    bundlerTransport: custom({
      async request({ method, params }) {
        // Only the UserOp hash is known to the bundler; the bundle tx always succeeds.
        if (method === 'eth_getUserOperationReceipt' && params[0] === USER_OP_HASH) {
          return {
            userOpHash: USER_OP_HASH, entryPoint: ENTRY_POINT, sender: CONTRACT, nonce: '0x0',
            success, actualGasCost: toHex(1000n), actualGasUsed: toHex(10n), logs: [],
            receipt: {
              transactionHash: TX_HASH, status: '0x1', blockNumber: '0x1', blockHash: pad('0x1'),
              transactionIndex: '0x0', gasUsed: '0xffff', cumulativeGasUsed: '0xffff',
              effectiveGasPrice: '0x1', logs: [], type: '0x2', from: CONTRACT, to: ENTRY_POINT,
            },
          }
        }
        return null
      },
    }, { retryCount: 0 }),
  }).extend(publicActions).extend(() => ({
    sendUserOperation: async ({ calls }) => { sent.push(calls); return USER_OP_HASH },
    estimateUserOperationGas: async () => {
      if (estimateError) throw estimateError
      return { callGasLimit }
    },
  }))
  return { client, sent }
}

// Render a hook once and hand back its API
function getHook(useHook) {
  let api
  ReactDOMServer.renderToStaticMarkup(React.createElement(() => { api = useHook(); return null }))
  return api
}

const call = { to: CONTRACT, abi, functionName: 'ping' }
const store = new Map()
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k),
}
console.error = () => {} // hooks log expected failures

const senders = {
  useTransaction: (client) => getHook(() => pkg.useTransaction({ smartAccountClient: client })).send(call),
  useBatchTransaction: (client) =>
    getHook(() => pkg.useBatchTransaction({ smartAccountClient: client })).send([call, call]),
  usePaymasterPolicy: (client) =>
    getHook(() => pkg.usePaymasterPolicy({
      smartAccountClient: client, smartAccountAddress: CONTRACT, policy: pkg.createPaymasterPolicy(),
    })).send(call),
  useStoreOnChain: (client) =>
    getHook(() => pkg.useStoreOnChain({
      smartAccountClient: client, contractAddress: CONTRACT, abi, functionName: 'ping',
    })).submit([]),
}

const tests = []
const test = (name, fn) => tests.push([name, fn])

for (const [name, send] of Object.entries(senders)) {
  test(`${name}: resolves to the transaction hash on success`, async () => {
    const { client, sent } = fakeClient({ success: true })
    assert.equal(await send(client), TX_HASH)
    assert.equal(sent.length, 1)
  })
  test(`${name}: fails when the inner call reverts`, async () => {
    assert.equal(await send(fakeClient({ success: false }).client), null)
  })
}

test('createContractClient.write: throws when the inner call reverts', async () => {
  const make = (success) => pkg.createContractClient({
    address: CONTRACT, abi, smartAccountClient: fakeClient({ success }).client,
  })
  assert.equal(await make(true).write.ping(), TX_HASH)
  await assert.rejects(make(false).write.ping(), { code: 'REVERTED' })
})

test('usePaymasterPolicy: maxGasPerTx blocks before sending', async () => {
  const run = async (options) => {
    const { client, sent } = fakeClient({ success: true, ...options })
    const result = await getHook(() => pkg.usePaymasterPolicy({
      smartAccountClient: client, smartAccountAddress: CONTRACT,
      policy: pkg.createPaymasterPolicy({ maxGasPerTx: 50_000n }),
    })).send(call)
    return { result, sent: sent.length }
  }
  assert.deepEqual(await run({ callGasLimit: 50_000n }), { result: TX_HASH, sent: 1 })
  assert.deepEqual(await run({ callGasLimit: 50_001n }), { result: null, sent: 0 })
  assert.deepEqual(await run({ estimateError: new Error('unavailable') }), { result: null, sent: 0 })
})

test('usePaymasterPolicy: counts the UserOp cost, including reverted ops', async () => {
  store.clear()
  await senders.usePaymasterPolicy(fakeClient({ success: true }).client)
  await senders.usePaymasterPolicy(fakeClient({ success: false }).client)
  const usage = JSON.parse([...store.values()][0])
  assert.equal(usage.txCount, 2)
  assert.equal(usage.gasWeiTotal, '2000')
})

test('extractRecordId: ignores logs from other contracts', () => {
  const foreign = log(ENTRY_POINT, [pad('0x1'), pad('0x99')])
  assert.equal(extractRecordId([foreign, log(CONTRACT, [RECORD_STORED, RECORD_ID])], CONTRACT), RECORD_ID)
  assert.equal(extractRecordId([foreign], CONTRACT), null)
  assert.equal(extractRecordId([], CONTRACT), null)
})

test('extractRecordId: prefers RecordStored over earlier events', async () => {
  const { toEventSelector } = await import('viem')
  const topic = toEventSelector('RecordStored(bytes32,bytes32,address,uint256)')
  const logs = [log(CONTRACT, [pad('0x1'), pad('0x99')]), log(CONTRACT, [topic, RECORD_ID])]
  assert.equal(extractRecordId(logs, CONTRACT), RECORD_ID)
})

test('createERC4337Config: passes sponsorshipPolicyId through', () => {
  const config = pkg.createERC4337Config({ chain: pkg.polygonAmoy, rpcUrl: 'https://rpc', sponsorshipPolicyId: 'sp_x' })
  assert.equal(config.sponsorshipPolicyId, 'sp_x')
})

test('sponsorshipPolicyId: rejected for a paymaster that would ignore it', () => {
  const make = (options) => pkg.createERC4337Config({ chain: pkg.polygonAmoy, rpcUrl: 'https://rpc', ...options })
  assert.throws(() => make({ paymaster: 'alchemy', sponsorshipPolicyId: 'sp_x' }), /only works with the 'pimlico' paymaster/)
  assert.doesNotThrow(() => make({ paymaster: 'alchemy' }))
})

test('useSmartAccount: reports a bad sponsorship config before login', () => {
  const render = (paymaster) => getHook(() => pkg.useSmartAccount({
    chain: pkg.polygonAmoy, rpcUrl: 'https://rpc', paymaster, sponsorshipPolicyId: 'sp_x',
  }))
  const bad = render('alchemy')
  assert.equal(bad.authenticated, false)
  assert.match(bad.error, /only works with the 'pimlico' paymaster/)
  assert.equal(render('pimlico').error, null)
})

let failed = 0
for (const [name, fn] of tests) {
  let timer
  try {
    await Promise.race([fn(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timed out after 5s')), 5000)
    })])
    console.log(`✅ ${name}`)
  } catch (err) {
    failed++
    console.log(`❌ ${name}\n   ${err.message.split('\n')[0]}`)
  } finally {
    clearTimeout(timer)
  }
}
console.log(failed ? `\n${failed} of ${tests.length} failed` : `\nAll ${tests.length} passed`)
process.exit(failed ? 1 : 0)
