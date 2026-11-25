/** Original vector illustrations; decorative, not photographs of prepared recipes. */
export function GroceryArt() {
  return <svg viewBox="0 0 360 230" aria-hidden="true" className="grocery-art">
    <ellipse cx="191" cy="207" rx="124" ry="14" fill="#1d523e" opacity=".10" />
    <path d="M116 70c-15-25-8-51 0-58 25 3 34 27 28 57M130 75c17-34 37-37 47-31 5 19-9 36-33 44" fill="#3d8260" />
    <path d="M122 40l25 92" stroke="#c2dbad" strokeWidth="4" fill="none" />
    <g transform="rotate(18 221 96)"><rect x="204" y="28" width="27" height="87" rx="10" fill="#90b982"/><rect x="208" y="17" width="19" height="17" rx="4" fill="#315f45"/><rect x="205" y="60" width="25" height="25" fill="#f2e4be"/></g>
    <path d="M155 98c-19-7-34-25-25-35 12-11 24 0 30 13-3-23 4-40 16-36 13 5 9 29 0 43 15-14 32-17 35-5 4 12-17 22-37 24" fill="#78aa6e" />
    <g transform="rotate(18 260 105)"><path d="M255 94c-26-35-17-57-4-59 8 14 11 36 10 54 8-33 21-45 31-40 3 17-15 37-28 46" fill="#3e8058"/><path d="M239 92q22-13 41 2l-28 85q-6 10-10-3Z" fill="#e6a35a"/><path d="M247 113l19 4m-21 17l14 3" stroke="#bc7b40" strokeWidth="3" strokeLinecap="round"/></g>
    <circle cx="188" cy="99" r="25" fill="#d4724f"/><path d="M188 80l-6-10 10 5 8-6-5 14" fill="#44754d"/>
    <path d="M101 100h169l-17 105H120Z" fill="#e6bf84"/>
    <path d="M101 100h169l-7 15H107Z" fill="#f1d29e"/>
    <path d="M153 108c0-42 65-42 65 0" stroke="#b48b54" strokeWidth="7" fill="none"/>
    <path d="M101 100l19 105 20-11-11-84" fill="#cda56b" opacity=".55"/>
    <circle cx="190" cy="157" r="28" fill="#f3dbb3"/>
    <path d="M177 158h25c-1 11-7 15-13 15s-11-4-12-15m12-5c-6-1-10-5-9-10 6 0 10 4 9 10m2 0c-1-8 4-13 10-13 0 7-4 12-10 13" fill="#537652"/>
    <path d="M66 141c-17-12-12-27 2-27 14 0 19 15 2 28l-2 2Z" fill="#efc884"/>
    <path d="M302 72l4 6-4 6-4-6Z" fill="#d8ad68"/>
    <circle cx="83" cy="72" r="4" fill="#81ab72"/><circle cx="291" cy="163" r="5" fill="#94b585"/>
  </svg>;
}

export function FoodArt({ tone = "green", compact = false }: { tone?: string; compact?: boolean }) {
  const colors: Record<string, [string,string,string]> = {green:["#dce8d3","#6b9761","#d39c62"],tomato:["#f6e0d3","#c86c4d","#e7bb68"],pepper:["#e6e7cf","#a37b55","#c65d42"],mushroom:["#e8dfd5","#aa8665","#b6a48a"],shrimp:["#f3e5d8","#df9a79","#83a46b"],pumpkin:["#f3e5c6","#dfac5c","#98a268"],corn:["#ede7c8","#d1b359","#79a26e"],berry:["#efe1e3","#ab6d7d","#d8b77c"]};
  const [bg, a, b] = colors[tone] || colors.green;
  return <svg viewBox="0 0 320 180" aria-hidden="true" className={`food-art ${compact?"compact":""}`} style={{background:bg}}>
    <ellipse cx="163" cy="135" rx="94" ry="19" fill="#3d4431" opacity=".10"/>
    <ellipse cx="158" cy="97" rx="94" ry="64" fill="#faf9f3"/>
    <ellipse cx="158" cy="97" rx="77" ry="51" fill="#efeee3"/>
    <ellipse cx="159" cy="96" rx="70" ry="47" fill="#fffaf0"/>
    {[0,1,2,3,4,5,6].map(i=><g key={i} transform={`translate(${113+(i%3)*23} ${73+Math.floor(i/3)*23}) rotate(${i*18})`}><rect width="26" height="20" rx="6" fill={a}/><path d="M6 5h13M6 10h13" stroke="#ffffff" strokeWidth="1.5" opacity=".35"/></g>)}
    {[0,1,2,3,4].map(i=><g key={i} transform={`translate(${184+(i%2)*19} ${70+Math.floor(i/2)*23})`}><circle r="13" fill={b}/><circle cx="-6" cy="-6" r="8" fill={b}/><circle cx="7" cy="-7" r="8" fill={b}/><path d="M0 2l1 12" stroke="#6b8750" strokeWidth="3"/></g>)}
    <path d="M128 62l5 9m19-15 4 9m-44 44 10 3m43 7 8 3m14-59 6 7" stroke="#557d4d" strokeWidth="3" strokeLinecap="round"/>
    <path d="M264 39l-7 113M271 40l-7 114" stroke="#8b765d" strokeWidth="4" strokeLinecap="round"/>
    <circle cx="49" cy="57" r="15" fill="#769766"/><path d="M40 50l18 13m-9-20 2 28" stroke="#b2c1a0" strokeWidth="2"/>
  </svg>;
}
