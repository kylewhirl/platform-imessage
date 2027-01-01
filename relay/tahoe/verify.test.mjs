import test from 'node:test'
import assert from 'node:assert/strict'
import {verifyGroup} from './verify.mjs'

const plan = {title:'Sample', groupID:'one', sender:'local', handles:['a','b','c'], member:'c'}
const state = {title:'Sample', gid:'one', sender:'local', departed:0}

test('member changes check the whole roster', () => {
  const remove = {...plan, action:'remove'}
  assert.ok(verifyGroup(remove, state, ['a','b']))
  assert.ok(!verifyGroup(remove, state, ['a','c']))
  const add = {...plan, handles:['a','b'], action:'add'}
  assert.ok(verifyGroup(add, state, plan.handles))
  assert.ok(!verifyGroup(add, state, ['a','b','d']))
})
test('image changes require a new identifier on the same conversation', () => {
  const change = {...plan, action:'photo', beforePhoto:'old'}
  for (const id of ['', 'old']) assert.ok(!verifyGroup(change,state,plan.handles,id))
  assert.ok(!verifyGroup(change,{...state,gid:'two'},plan.handles,'new'))
  assert.ok(verifyGroup(change,state,plan.handles,'new'))
})
test('renaming and leaving require the expected final state', () => {
  const rename = {...plan, action:'rename', newName:'Temporary'}
  assert.ok(!verifyGroup(rename,state,plan.handles))
  assert.ok(verifyGroup(rename,{...state,title:'Temporary'},plan.handles))
  const leave = {...plan, action:'leave'}
  assert.ok(!verifyGroup(leave,{...state,departed:1},[]))
  assert.ok(!verifyGroup({...leave,authorizeDeparture:true},state,plan.handles))
  assert.ok(verifyGroup({...leave,authorizeDeparture:true},{...state,departed:1},[]))
})
