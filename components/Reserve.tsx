'use client';
import {localDay,TZ,WALK_IN_MESSAGE} from '@/lib/constants';
import {useEffect,useState} from 'react';
import {useLanguage} from '@/components/SiteShell';
import Link from 'next/link';
import BookingCalendar from '@/components/BookingCalendar';

type Receipt={confirmation_code:string;starts_at:string;party_size:number;guest_name:string;guest_phone:string};
type ManagedBooking=Receipt&{notes:string;status:string;updated_at:string;can_manage:boolean};
const strings={
 zh:{
  bookingConfirmed:'訂位成功',bookingCode:'訂位編號',guest:'訂位姓名',persons:'用餐人數',date:'用餐日期',time:'入席時間',personUnit:' 位',
  copyTitle:'複製訂位資料',copied:'訂位資訊已複製',copyFailed:'複製失敗，請手動截圖保存',
  receiptNotice:'請複製訂位資料，貼到官方LINE，餐廳將核對確認。',changeNotice:'＊若需取消/修改訂位，請提前至訂位系統更改',
  heading:'預約 TANO 的一席',tagline:'炭火慢慢逼出肉香，也定下 TANO 的味道。',
  diningDate:'用餐日期',party:'用餐人數',chooseTime:'選擇入席時間',loading:'查詢可訂時段中…',empty:'當日目前沒有可訂時段',closed:'本日公休',full:'本日訂位額滿',unavailable:'目前沒有可開放的訂位時段',
  contactName:'聯絡姓名',phone:'手機號碼',namePlaceholder:'請填寫姓名',phonePlaceholder:'09xxxxxxxx',
  notes:'備註（選填）',notesPlaceholder:'例如：過敏資訊',requiredName:'請填寫聯絡姓名',requiredPhone:'請填寫手機號碼',phoneFormat:'10 碼手機號碼',
  terms:'尖峰時段(若客滿)用餐時間為 90 分鐘，離峰時段則不限時。\n送出即同意訂位保留與取消規則依餐廳為主。',
  submit:'確認訂位',submitting:'送出中…',largeParty:'6 人以上請透過 TANO LINE 官方帳號聯絡餐廳。',
  connectionFailed:'連線失敗，請重新整理',notComplete:'訂位未完成',networkError:'網路錯誤，請確認訂位是否成立再重試',
 },
 en:{
  bookingConfirmed:'Reservation Confirmed',bookingCode:'Reservation Code',guest:'Name',persons:'Party Size',date:'Date',time:'Time',personUnit:' guests',
  copyTitle:'Copy all reservation details',copied:'Reservation details copied',copyFailed:'Unable to copy. Please save a screenshot instead.',
  receiptNotice:'Copy your reservation details and send them to our official LINE account',changeNotice:'*To cancel or change your reservation, please use the booking system in advance.',
  heading:'Reserve a Table at TANO',tagline:'Slowly grilled over charcoal, crafted with the unmistakable taste of TANO.',
  diningDate:'Dining Date',party:'Party Size',chooseTime:'Select an Arrival Time',loading:'Checking available times…',empty:'No available times for this date',closed:'Closed today',full:'Fully booked today',unavailable:'No booking times available',
  contactName:'Contact Name',phone:'Mobile Number',namePlaceholder:'Enter your name',phonePlaceholder:'09xxxxxxxx',
  notes:'Notes (optional)',notesPlaceholder:'e.g., food allergies',requiredName:'Please enter your name',requiredPhone:'Please enter your mobile number',phoneFormat:'10-digit mobile number',
  terms:'During peak hours (when fully booked), dining time is limited to 90 minutes. Otherwise, stay as long as you like.\nBy submitting, you agree that the restaurant’s reservation holding and cancellation policies apply.',
  submit:'Confirm Reservation',submitting:'Submitting…',largeParty:'For parties of 6 or more, please contact TANO through our official LINE account.',
  connectionFailed:'Connection failed. Please refresh the page.',notComplete:'Reservation could not be completed',networkError:'Network error. Please check whether your reservation was confirmed before trying again.',
 }
} as const;

export default function Reserve({edit=false}:{edit?:boolean}){
 const {language}=useLanguage();const t=strings[language];
 const [date,setDate]=useState(''),[party,setParty]=useState(2),[time,setTime]=useState(''),[dayState,setDayState]=useState<'closed'|'full'|'unavailable'|'available'|'walk_in'>('unavailable'),[name,setName]=useState(''),[phone,setPhone]=useState(''),[notes,setNotes]=useState('');
 const [slotOptions,setSlotOptions]=useState<{time:string;full:boolean;disabled:boolean}[]>([]);
 const [dayNotice,setDayNotice]=useState('');
 const [busy,setBusy]=useState(false),[loading,setLoading]=useState(false),[error,setError]=useState(''),[receipt,setReceipt]=useState<Receipt|null>(null),[duplicateDialog,setDuplicateDialog]=useState(false);
 const [key]=useState(()=>crypto.randomUUID()),[copied,setCopied]=useState(false);
 const [original,setOriginal]=useState<ManagedBooking|null>(null),[initializing,setInitializing]=useState(edit);
 const [ready,setReady]=useState(!edit),[refreshSlots,setRefreshSlots]=useState(0);
 useEffect(()=>{
  if(edit)return;
  setDate(current=>current||localDay());
 },[edit]);
 useEffect(()=>{if(!edit)return;let active=true;
  fetch('/api/customer-booking',{cache:'no-store'}).then(async r=>{
   const v=await r.json();if(!r.ok)throw Error(v.error||'請先驗證訂位');
   return v.reservation as ManagedBooking;
  }).then(r=>{if(!active)return;
   if(!r.can_manage){setError('此筆訂位目前無法線上修改');return;}
   const when=new Date(r.starts_at);
   const d=localDay(when);
   setOriginal(r);setDate(d);setParty(r.party_size);setName(r.guest_name);
   setPhone(r.guest_phone);setNotes(r.notes||'');
   setReady(true);
  }).catch(e=>{if(active)setError(e instanceof Error?e.message:'請重新查詢訂位');})
  .finally(()=>{if(active)setInitializing(false);});
  return()=>{active=false;};
 },[edit]);
 useEffect(()=>{if(!ready||!date)return;let live=true;setTime('');setError('');setLoading(true);fetch(edit?
  `/api/customer-booking?mode=slots&date=${date}&partySize=${party}`:
  `/api/availability?date=${date}&partySize=${party}`,{cache:'no-store'})
  .then(async r=>{const v=await r.json();if(!r.ok)throw Error(v.error||t.connectionFailed);return v;}).then(x=>{if(live){setSlotOptions(x.slotOptions||(x.slots||[]).map((time:string)=>({time,full:false,disabled:false})));setDayState(x.state||'unavailable');setDayNotice(x.notice||'');if(x.error)setError(language==='zh'?x.error:t.notComplete);
   if(edit&&original){
    const when=new Date(original.starts_at);
    const originalDay=localDay(when);
    const originalTime=new Intl.DateTimeFormat('en-GB',{timeZone:TZ,hour:'2-digit',minute:'2-digit',hour12:false}).format(when);
    if(date===originalDay&&party===original.party_size){
     setSlotOptions(prev=>{
      const existing=prev.find(option=>option.time===originalTime);
      return existing?prev.map(option=>option.time===originalTime?{...option,full:false,disabled:x.state==='walk_in'}:option):
       [...prev,{time:originalTime,full:false,disabled:x.state==='walk_in'}].sort((a,b)=>a.time.localeCompare(b.time));
     });
     setTime(originalTime);
    }
   }
  }})
  .catch(e=>{if(live){setSlotOptions([]);setDayState('unavailable');setDayNotice('');setError(e instanceof Error?e.message:t.connectionFailed);}}).finally(()=>{if(live)setLoading(false);});return()=>{live=false;};},[date,party,language,t.connectionFailed,t.notComplete,edit,ready,original,refreshSlots]);
 useEffect(()=>{if(!copied)return;const timer=setTimeout(()=>setCopied(false),2000);return()=>clearTimeout(timer);},[copied]);
 async function submit(e:React.FormEvent){e.preventDefault();if(!date||!time||busy)return;
  if(!/^09\d{8}$/.test(phone)){setError(t.phoneFormat);return;}
  if(!name.trim()){setError(t.requiredName);return;}
  setBusy(true);setError('');
  try{
   const body=edit?{action:'update',date,time,partySize:party,notes,expectedUpdatedAt:original?.updated_at}:{date,time,partySize:party,name,phone,notes,idempotencyKey:key,source:'web'};
   const r=await fetch(edit?'/api/customer-booking':'/api/reservations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
   const v=await r.json();if(!r.ok){
    if(!edit&&r.status===409&&v.code==='DUPLICATE_PHONE_DAY'){
     setDuplicateDialog(true);
     return;
    }
    setError(language==='zh'?(v.error||t.notComplete):t.notComplete);
    if(edit&&r.status===409){setRefreshSlots(n=>n+1);}
    return;
   }
   setReceipt({...v.reservation,guest_phone:phone});
  }
  catch{setError(t.networkError);}finally{setBusy(false);}
 }
 if(edit&&initializing)return <section className="panel narrow"><p className="muted">載入原訂位中…</p></section>;
 if(edit&&!original)return <section className="panel narrow"><h1>無法修改訂位</h1><p role="alert" className="error">{error||'請重新查詢訂位'}</p><a href="/reserve/manage">返回查詢訂位</a></section>;
 if(receipt){
  const when=new Date(receipt.starts_at);
  const calendarDate=localDay(when).replace(/-/g,'/');
  const weekday=new Intl.DateTimeFormat('en-US',{timeZone:TZ,weekday:'short'}).format(when);
  const dateText=`${calendarDate} (${weekday}.)`;
  const timeText=new Intl.DateTimeFormat('en-GB',{timeZone:TZ,hour:'2-digit',minute:'2-digit',hour12:false}).format(when);
  const copyText=[`${t.bookingCode}：${receipt.confirmation_code}`,`${t.guest}：${receipt.guest_name}`,`${t.persons}：${receipt.party_size}`,`${t.date}：${dateText}`,`${t.time}：${timeText}`,`${t.phone}：${receipt.guest_phone}`,'',edit?'訂位資訊已更新':t.changeNotice].join('\n');
  return <section className="panel narrow">
   <div className="eyebrow">BOOKING CONFIRMED</div><h1>{edit?'訂位修改成功！':t.bookingConfirmed}</h1>
   <div className="receipt">
    <p>{t.bookingCode}：{receipt.confirmation_code}</p>
    <p>{t.guest}：{receipt.guest_name}</p>
    <p>{t.persons}：{receipt.party_size}</p>
    <p>{t.date}：{dateText}</p>
    <p>{t.time}：{timeText}</p>
    <p>{t.phone}：{receipt.guest_phone}</p>
    {!edit&&<p className="receipt-change-notice">{t.changeNotice}</p>}
    {edit&&<p className="receipt-change-notice">訂位資訊已更新</p>}
    {edit&&<p>備註：{notes||'無'}</p>}
   </div>
   {copied&&<div role="status" className="copy-popup">{t.copied}</div>}
   {error&&<p role="alert" className="error">{error}</p>}
   <p className="receipt-notice receipt-highlight">請<strong>複製</strong>訂位資料，貼到<strong>官方LINE</strong>，餐廳將核對確認。</p>
   <div className="receipt-copy-container"><button type="button" className="primary receipt-copy-button" onClick={async()=>{try{await navigator.clipboard.writeText(copyText);setCopied(true);}catch{setError(t.copyFailed);}}}><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg><span>{t.copyTitle}</span></button></div>
  </section>;
 }
 return <section className="panel narrow">
  <div className="eyebrow">RESERVATION</div><h1>{edit?'修改訂位':t.heading}</h1>
  <form onSubmit={submit}>
   <div className="two">
    <BookingCalendar date={date} onSelect={value=>{if(value!==date){setTime('');setSlotOptions([]);setDayState('unavailable');setDayNotice('');setDate(value);}}}/>
    <label>{t.party}<select value={party} onChange={e=>setParty(Number(e.target.value))}>{[1,2,3,4,5].map(n=><option key={n} value={n}>{n}{t.personUnit}</option>)}</select></label>
   </div>
   <label>{t.chooseTime}</label>
   {dayState==='walk_in'&&date&&!loading&&<p role="status" className="notice">{dayNotice||WALK_IN_MESSAGE}</p>}
   <div className="slots">{!date?'請先選擇用餐日期':loading?t.loading:slotOptions.length?slotOptions.map(option=><button type="button" disabled={option.disabled||dayState==='walk_in'} className={option.time===time&&!option.disabled&&dayState!=='walk_in'?'selected':''} key={option.time} onClick={()=>setTime(option.time)}>{option.time}{option.full?'（滿）':''}</button>):dayState==='walk_in'?null:dayState==='closed'?t.closed:dayState==='full'?t.full:t.unavailable}</div>
   <div className="two">
    <label>{t.contactName} <span className="required-star" aria-hidden="true">*</span><input disabled={edit} value={name} required maxLength={80} autoComplete="name" onChange={e=>setName(e.target.value)} placeholder={t.namePlaceholder}/></label>
    <label>{t.phone} <span className="required-star" aria-hidden="true">*</span>
     <input disabled={edit} type="tel" inputMode="numeric" autoComplete="tel-national" pattern="09[0-9]{8}" minLength={10} maxLength={10} required value={phone}
      onInvalid={e=>{const input=e.currentTarget;input.setCustomValidity(input.validity.valueMissing?t.requiredPhone:t.phoneFormat);}}
      onChange={e=>{e.currentTarget.setCustomValidity('');setPhone(e.target.value.replace(/\D/g,'').slice(0,10));}}
      placeholder={t.phonePlaceholder}/>
    </label>
   </div>
   <label>{t.notes}<textarea maxLength={500} value={notes} onChange={e=>setNotes(e.target.value)} placeholder={t.notesPlaceholder} rows={3}/></label>
   {edit&&<p className="muted small">姓名與手機號碼不可自行修改，如需更正請聯絡餐廳。</p>}
   <p className="muted small reservation-terms">{t.terms}</p>
   {error&&<p role="alert" className="error">{error}</p>}
   <button className="primary full" disabled={!time||busy||loading}>{busy?t.submitting:edit?'確定修改訂位':t.submit}</button>
  </form>
  <p className="muted center">{t.largeParty}</p>
  {edit&&<p className="center"><a href="/reserve/manage">返回原訂位</a></p>}
  {!edit&&duplicateDialog&&<div className="booking-modal-backdrop" role="presentation" onClick={()=>setDuplicateDialog(false)}>
   <div className="booking-modal duplicate-booking-modal" role="dialog" aria-modal="true" aria-labelledby="duplicate-booking-title" onClick={e=>e.stopPropagation()}>
    <button type="button" aria-label="關閉提示" className="duplicate-booking-close" onClick={()=>setDuplicateDialog(false)}>×</button>
    <h2 id="duplicate-booking-title">已有當日訂位</h2>
    <p>這隻手機在當天已有訂位，請直接修改訂位資訊，避免重複訂位</p>
    <Link href="/reserve/manage" className="booking-link-primary">修改訂位資訊</Link>
   </div>
  </div>}
 </section>;
}
