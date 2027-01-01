// Each subprocess owns a single guarded step. Never infer a successful write from an AX result.
import {spawnSync} from 'node:child_process'
import {resolve} from 'node:path'

export function interaction(spec,op,checkState) {
  let pid=0, launched=0
  function step(action,options={}){
    if(action!=='close') {
      checkState()
      if(Date.now()>=Math.min(spec.expires,op.expires))throw Error('expired')
    }
    const input=JSON.stringify({...spec,...op,...options,action,pid,ownedPID:pid,launched})
    const r=spawnSync(resolve('GroupUI'),[],{input,encoding:'utf8',timeout:22000,maxBuffer:16384})
    if(r.status!==0)throw Error('UI stopped at '+action+' '+(r.stdout?.match(/^STOP [a-zA-Z ]+$/m)?.[0]||''))
    if(action==='open'){
      pid=Number(r.stdout.match(/^PID (\d+)$/m)?.[1])
      launched=Number(r.stdout.match(/^LAUNCHED ([0-9.]+)$/m)?.[1])
      if(!(pid>1&&launched>0))throw Error('no isolated window')
    }
  }
  function run(){
    step('open')
    if(op.action==='messages')return step('messages')
    step('details')
    switch(op.action){
    case 'inspect': return
    case 'rename':
      step('edit')
      step('editor')
      return step('rename')
    case 'preview':
    case 'photo':
      step('edit')
      step('editor')
      step('emojiPanel')
      step('searchEmoji')
      step('chooseEmoji')
      step('color')
      return step(op.action==='preview'?'cancelEditor':'photo')
    case 'add':
      step('addPanel')
      step('stageAdd')
      step('chooseRecipient')
      return step('add',{tokenReady:true})
    case 'remove':
      // The menu index only locates a candidate. The menu must contain the approved phone number.
      step('menu'+spec.menuIndex)
      step('remove',{confirmRemoval:false})
      return step('remove',{confirmRemoval:true})
    case 'preview-leave':
      step('scroll')
      step('leavePrompt')
      return step('leaveCancel')
    case 'leave':
      if(spec.authorizeDeparture!==true)throw Error('missing departure authorization')
      step('scroll')
      step('leavePrompt')
      return step('leave')
    default: throw Error('unsupported action')
    }
  }
  return {run,close:()=>{if(pid>1&&launched>0)step('close')}}
}
