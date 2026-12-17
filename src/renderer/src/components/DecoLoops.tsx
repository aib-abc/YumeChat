import React, { memo } from 'react'
import { useApp } from '../store/app'

// Each tableau is drawn in its own coordinates. Only the selected theme mounts.
const range = (n: number) => Array.from({length:n}, (_,i) => i)
const outline = '#513d2b'

function Pot({index:i}: {index:number}): JSX.Element {
  const succulent = i%3===1
  return <g transform={'translate('+(34+75*i)+' 68) scale('+(i%2 ? .84: .98)+')'} stroke={outline} strokeWidth="1.25" strokeLinejoin="round">
    <ellipse rx="24" ry="3.4" fill="#553426" opacity=".3" stroke="none"/>
    <path d="M-22-29 Q-20-4-13-1 Q0 3 13-1 Q20-4 22-29Z" fill={'url(#pot'+(i%3)+')'}/>
    <path d="M-18-21 Q0-16 19-21 M-14-15 Q-13-9-10-7" stroke="#fff2ca" opacity=".55" fill="none"/>
    <rect x="-24" y="-31" rx="4" width="48" height="9" fill={'url(#pot'+(i%3)+')'}/>
    <ellipse cy="-30" rx="22" ry="4" fill="#694831"/>
    <g className="sprig">
      {range(succulent?9:5).map(j=><g key={j} transform={'translate(0 -29) rotate('+ (succulent?(j-4)*17:(j-2)*31) +') scale('+(0.78+.22*Math.cos(j*i))+')'}>
        <path d={succulent?'M0 0 Q-12-8 0-26 Q13-9 0 0Z':'M0-8 Q-15-17 0-39 Q16-20 0-8Z'} fill={['#607946','#a4b571','#527a48','#85a25a','#4b6c40'][(i+j)%5]}/>
        <path d={succulent?'M0 0 V-19':'M0 0 Q-2-15 0-33 M0-16 l5-7 M0-20 l-5-7'} stroke="#354f30" strokeWidth="1.1" fill="none"/>
      </g>)}
      {i%3===0&&<g transform="translate(8 -54)" fill="#faaf76">{range(5).map(j=><ellipse key={j} transform={'rotate('+72*j+')'} ry="5.5" rx="3.8" cy="-5" />)}<circle r="3.5" fill="#ffd878"/></g>}
    </g>
  </g>
}

export const ChatBand = memo(function ChatBand({theme}:{theme:string}) {
  if(theme==='greenhouse') return <div className="plant-rail" aria-hidden="true">
    <svg viewBox="0 0 670 75" preserveAspectRatio="xMidYMax meet">
      <defs>{[['#e1c5a0','#a78369'],['#adb092','#787b68'],['#e59969','#993f2a']].map(([light,dark],i)=>
        <linearGradient key={i} id={'pot'+i}><stop stopColor={dark}/><stop offset=".23" stopColor={light}/><stop offset=".56" stopColor={light}/><stop offset="1" stopColor={dark}/></linearGradient>)}</defs>
      {range(9).map(i=><Pot index={i} key={i}/>)}
    </svg>
  </div>
  if(theme==='cyber') return <div className="signal-rail" aria-hidden="true">
    <svg width="100%" height="20" viewBox="0 0 640 20" preserveAspectRatio="none">
      <path stroke="currentColor" fill="none" d="M0 13H90l4-4h77l6 6h252l5-5h64l4-4h138"/>
      {range(127).map(i=><path key={i} stroke={i%9===0?'#d99eff':'currentColor'} opacity=".6" d={'M'+(i*5)+' 0v'+(i%8===0?8:3)}/>)}
    </svg>
  </div>
  return null
})

function Camp(): JSX.Element {
  return <svg viewBox="0 0 420 640" preserveAspectRatio="xMidYMax slice">
    <defs>
      <path id="pine" d="M0 0 L-6-39 -39-29 -21-63 -35-54 -16-98 -29-88 -10-130 -18-124 0-180 16-121 10-126 30-87 16-95 38-53 23-61 40-28 5-38 4 0Z"/>
      <linearGradient id="tent" x2="0" y2="1"><stop stopColor="#fff5df"/><stop offset="1" stopColor="#d5b38d"/></linearGradient>
      <linearGradient id="canvas" x2="1" y2="1"><stop stopColor="#b48361"/><stop offset=".45" stopColor="#fde7c8"/><stop offset=".7" stopColor="#e1bd91"/><stop offset="1" stopColor="#fff3e4"/></linearGradient>
    </defs>
    <path d="M-20 375 56 233 103 271 167 199 211 248 229 240 313 313 400 198 433 236V550H-20" fill="#d7d4bd"/>
    <path d="M95 287 167 199 197 234 175 222 194 253 156 224 137 267 134 251Z" fill="#fffaf2"/>
    {range(21).map(i=><use key={i} href="#pine" fill={i%2?'#939d81':'#abb29a'} transform={'translate('+(i*22)+' '+(377+Math.sin(i)*19)+') scale('+(0.44+.48*Math.cos(i*0.33)**2)+')'}/>)}
    <path d="M0 385 Q143 311 420 367V650H0Z" fill="#ede9d9"/>
    <use href="#pine" x="45" y="411" fill="#65775c"/><use href="#pine" transform="translate(4 418) scale(1.5)" fill="#506650"/>
    <path d="M0 480 Q190 402 420 449V650H0Z" fill="#fffaf0"/>
    <g stroke="#785139" strokeWidth="2" strokeLinejoin="round">
      <path d="M206 308 380 324 Q420 403 469 449L267 472Z" fill="url(#tent)"/>
      <path d="M98 448Q166 391 206 308Q231 399 295 472Z" fill="#fff5e4"/>
      <path d="M149 450 Q194 402 206 325 L249 463Z" fill="#96755c"/>
      <path d="M206 325 Q219 434 201 454 M125 461 207 297 302 479 M207 306 65 442 M376 328 410 458" fill="none"/>
      <path d="M-10-10H220Q173 100-9 193Z M430-10H206Q268 114 432 176Z" fill="url(#canvas)"/>
      <path d="M0 163Q107 125 194 0 M0 121Q102 91 164 0M248 0Q320 98 430 130M295 0Q378 91 435 98" fill="none" opacity=".38"/>
    </g>
    <g stroke="#603921" strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round">
      <path d="M308 552 358 454 M360 559 306 500 M324 561 388 466 M386 551 365 506" fill="none" strokeWidth="5"/>
      <path d="M293 498 333 491 356 449 397 458 375 519Q339 527 293 498Z" fill="#c7733a"/>
      <path d="M294 498Q340 489 375 519 M354 456 390 464" fill="none"/>
      <path d="M112 589 183 549 191 564 120 603Z M109 557 185 587 179 602 104 573Z" fill="#956042"/>
      <ellipse cx="115" cy="596" rx="8" ry="9" fill="#cc9962"/>
      <g className="flame"><path d="M148 579C111 577 98 548 119 516Q118 541 132 526C153 492 130 487 153 466C147 501 185 504 169 540Q181 536 182 520C208 569 165 583 148 579Z" fill="#ee6c2b"/>
      <path fill="#ffcb58" stroke="none" d="M148 575Q120 574 128 548L137 553Q151 542 149 517Q176 541 165 552L177 544Q178 577 148 575Z"/></g>
    </g>
    {range(12).map(i=><path key={i} transform={'translate('+(18+i*35)+' '+(545+63*Math.sin(i*4)**2)+')'} d="M0 0l-5-7m5 7 2-11m-2 11 6-6" fill="none" stroke="#808760" strokeWidth="1.8"/>)}
  </svg>
}

function Leaves(): JSX.Element {
  return <svg viewBox="0 0 420 620" preserveAspectRatio="xMidYMid slice" className="sunleaves">
    <defs><g id="blade">
      <path d="M0 0C-140-12-115-171 0-230 C112-172 131-12 0 0" fill="#465b28"/>
      <path d="M0 83Q-7-56 0-217 M0-35Q30-74 68-75 M0-83Q-21-106-60-107 M0-118Q31-146 55-142 M0-55Q-39-75-68-61" stroke="#eef6ac" fill="none" opacity=".42" strokeWidth="4"/>
      {range(4).map(i=><g key={i} transform={'translate(0 '+(-24-i*41)+')'} fill="#fff4dd">
        <path d="M11 1Q53-25 97-20L99-3Q56-20 11 1"/>
        <path d="M-14-14Q-81-50-95-33L-93-24Q-47-34-14-14"/>
      </g>)}
    </g></defs>
    <use href="#blade" transform="translate(-8 34) rotate(120) scale(1.14)"/>
    <use href="#blade" transform="translate(145 -20) rotate(158) scale(.97)"/>
    <use href="#blade" transform="translate(-55 199) rotate(134) scale(1.06)"/>
    <use href="#blade" transform="translate(458 111) rotate(-140) scale(1.13)"/>
    <use href="#blade" transform="translate(399 508) rotate(-32) scale(1.19)"/>
    <use href="#blade" transform="translate(471 601) rotate(-70) scale(1.0)"/>
    <use href="#blade" transform="translate(55 672) rotate(48) scale(.85)"/>
  </svg>
}

function Cabinet(): JSX.Element {
  return <svg viewBox="0 0 390 155" preserveAspectRatio="xMidYMax meet" className="cabinet">
    <defs>
      <linearGradient id="brass"><stop stopColor="#402617"/><stop offset=".26" stopColor="#f5ce83"/><stop offset=".6" stopColor="#825730"/><stop offset="1" stopColor="#291a0e"/></linearGradient>
      <linearGradient id="glassInk"><stop stopColor="#492140"/><stop offset=".3" stopColor="#a47899"/><stop offset="1" stopColor="#49223f"/></linearGradient>
    </defs>
    <g stroke="#462a1d" strokeWidth="2" fill="url(#brass)" strokeLinejoin="round">
      <path d="M-4 122Q168 114 394 121L398 152H-5Z" fill="#9f734e"/>
      <path d="M-5 138H400 M8 131Q89 124 134 133M131 144Q242 139 339 146" fill="none"/>
      <path d="M26 127Q-5 86 36 74L34 49H57L54 74Q94 99 67 127Z"/>
      <rect x="23" y="72" rx="4" width="43" height="8"/><rect x="18" y="119" rx="4" width="56" height="8"/>
      <path d="M19 43L25 28 Q37-9 79 24L107 60Q73 34 57 47Z"/>
      <path d="M79 24Q47 9 35 46M26 104Q57 110 73 101" fill="none"/>
      {[0,1,2].map(i=><g key={i} transform={'translate('+(365-34*i)+' 125) scale('+(1-.18*i)+')'}><path d="M-21 0Q-36-23-12-42L-8-63H8L12-42Q34-23 21 0Z" fill="#e6d2cd" fillOpacity=".65"/>
        <path d="M-20-29Q-30-12-19-2H19Q30-14 20-29Z" fill="url(#glassInk)"/>
        <rect x="-13" y="-68" width="26" height="6" rx="3"/><path d="M-9-68-11-86H11L9-68Z" fill="#986743"/><path d="M-16-22-13-11" stroke="#fff4d5"/>
      </g>)}
    </g>
  </svg>
}

export const StageArt = memo(function StageArt({theme}:{theme:string}) {
  if(theme==='greenhouse') return <Leaves/>
  if(theme==='yuru') return <Camp/>
  if(theme==='letter') return <Cabinet/>
  if(theme==='cyber') return <div className="orbital"><i/><i/><i/></div>
  if(theme==='aqua') return <div className="reef">{range(14).map(i=><i key={i} style={{left:(3+i*31%95)+'%',animationDelay:-i*1.65+'s',width:(5+i%6*4)+'px'}}/>)}</div>
  return null
})

export const ShelfArt = memo(function ShelfArt(){
  const theme = useApp(s=>s.settings.ui.theme)
  if(theme==='letter') return <div aria-hidden="true" className="volumes">{['書簡集','星の手帖','遠い夏','月の図書館'].map((s,i)=><i key={i}>{s}</i>)}</div>
  if(theme==='cyber') return <div aria-hidden="true" className="iris-pair"><i/><i/></div>
  return null
})
