import {createHash} from 'node:crypto'
export const digest = text => createHash('sha256').update(text).digest('hex')

// The local model chooses a key, never an action or a target.
export const topics = {
  hiking:['⛰️','mountain','green','Hiking Plans',/hiking|hike|trail|mountain/i],
  dinner:['🍕','pizza','orange','Dinner Plans',/dinner|pizza|restaurant|supper/i],
  coffee:['☕','coffee','orange','Coffee Meetup',/coffee|cafe|latte/i],
  birthday:['🎂','birthday cake','pink','Birthday Plans',/birthday|bday/i],
  sports:['⚽','soccer ball','green','Game Day',/soccer|football|game day/i],
  travel:['✈️','airplane','cyan','Travel Plans',/flight|travel|airport|vacation/i],
  beach:['🌊','water wave','cyan','Beach Day',/beach|surfing|ocean/i],
  music:['🎵','musical note','purple','Music Night',/concert|music|band/i],
  movies:['🍿','popcorn','red','Movie Night',/movie|cinema|film night/i],
  camping:['⛺','tent','green','Camping Trip',/camping|campsite/i],
  cycling:['🚲','bicycle','green','Bike Ride',/cycling|bike|biking/i],
  brunch:['🥞','pancakes','orange','Brunch Plans',/breakfast|brunch|pancakes/i],
  work:['💼','briefcase','purple','Project Team',/project|workshop|meeting|deadline/i],
  skiing:['🎿','skis','cyan','Ski Trip',/skiing|ski trip|snowboarding/i],
  party:['🎉','party popper','pink','Party Plans',/party|celebration|wedding|graduation/i],
  wine:['🍷','wine glass','red','Wine Night',/wine|vineyard|winery/i],
  testing:['🧪','test tube','green','Trellis Testing',/trellis test|testing trellis|test tube|bridge test/i],
  pets:['🐾','paw prints','orange','Pet Plans',/dog|puppy|kitten|pets/i],
  running:['👟','running shoe','purple','Running Club',/marathon|running|jogging/i]
}

// Read the first length-prefixed NSString, without instantiating archived objects.
export function decode(row) {
  if (row.text?.trim()) return row.text.trim()
  if (!row.attributedBody) return ''
  const b=Buffer.from(row.attributedBody), pos=b.indexOf('NSString')
  if(pos<0)return ''
  let i=b.indexOf(Buffer.from([1,43]),pos+8)
  if(i<0||i-pos>48)return ''
  i+=2
  let n=b[i++]
  if(n===0x81&&i+2<=b.length){n=b.readUInt16LE(i);i+=2}
  else if(n>=0x80)return ''
  if(!n||n>8192||b[i+n]!==0x86)return ''
  return b.subarray(i,i+n).toString('utf8').trim()
}

export const addressed=(text,mode)=>mode==='commands'?/^\s*@?trellis\b/i.test(text):/\btrellis\b/i.test(text)

export function safeModel(raw) {
  try {
    const v=JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*/i,'').replace(/\x60{3}$/,'').trim())
    return {
      topic:Object.hasOwn(topics,v.topic)?v.topic:'',
      title:typeof v.title==='string' && /^[a-zA-Z]+(?: [a-zA-Z]+){1,3}$/.test(v.title) && v.title.length<=38?v.title:'',
      reply:typeof v.reply==='string' && v.reply.length<=330 &&
        !/[\u0000-\u001f\uFFFC@]|\d(?:[\s()+.-]*\d){6}|https?:|www\.|password|private key|access token/i.test(v.reply)?v.reply.trim():''
    }
  }catch{return {}}
}

export function decide({messages,model={},mode='addressed',config={},state={},now=Date.now()}) {
  const last=messages.at(-1)||'', requested=addressed(last,mode)
  const cmd=/^\s*@?trellis[ ,:!]+(.*)/i.exec(last)?.[1]||''
  if(/^(stop|pause|mute)\b/i.test(cmd))return {pause:true}
  if(/^(help|what can you do)[?!. ]*$/i.test(cmd))return {reply:'Trellis here. Ask me a question, say Trellis name this group, or ask for my contact.'}
  if(requested && /\b(contact|vcard|your number)\b/i.test(last))
    return config.contact?{contact:true}:{reply:'Trellis here. My contact card has not been configured yet.'}
  const explicit=/\b(name this|rename|update (?:our |the )?(?:name|icon)|group (?:image|icon|name))\b/i.test(cmd)
  const kind=model.topic||Object.keys(topics).find(t=>topics[t][4].test(last))
  const topic=topics[kind], actions={}
  if(topic&&(mode!=='commands'||explicit)&&(explicit||
    (kind!==state.topic&&(!state.topic||(now-state.changed>=21600000&&messages.length>=2))))){
    const [emoji,query,color,fallback]=topic
    actions.style={topic:kind,title:model.title||fallback,emoji,query,color}
  }
  if((requested||(mode==='topics'&&actions.style))&&!explicit){
    const answer=model.reply||(topic?'What should we decide next for '+topic[3].toLowerCase()+'?':'What would you like me to help with?')
    actions.reply='Trellis: '+answer.replace(/^trellis:\s*/i,'')
  }
  return actions
}

export function vcard(contact) {
  const line=/^\+[1-9]\d{6,14}$/.test(contact)?'TEL;TYPE=CELL:'+contact:
    /^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(contact)?'EMAIL;TYPE=INTERNET:'+contact:''
  if(!line)throw Error('invalid contact')
  return ['BEGIN:VCARD','VERSION:3.0','N:Trellis;;;;','FN:Trellis',line,'END:VCARD',''].join('\r\n')
}
