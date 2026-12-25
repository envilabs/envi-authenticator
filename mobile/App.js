import React,{useEffect,useMemo,useRef,useState} from 'react';
import {View,Text,TextInput,Pressable,FlatList,StyleSheet,Alert,Modal,SafeAreaView,Platform} from 'react-native';
import {StatusBar as RNStatusBar} from 'react-native';
const {totp,parseOtpAuth,base32Decode}=require('./totp');

const EMBER='#ff6a24',BG='#000',RAISED='#121212',HOVER='#191919',LINE='#242424',TEXT='#fafafa',QUIET='#a0a0a0';
const KEY='envi-authenticator-accounts-v1';
const DEMO=[
 {id:'demo-github',issuer:'GitHub',account:'haki',secret:'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',period:30,digits:6,demo:true},
 {id:'demo-google',issuer:'Google',account:'shellhaki@gmail.com',secret:'JBSWY3DPEHPK3PXP',period:30,digits:6,demo:true},
];

export function Logo({size=44}){
  return(<View style={{width:size,height:size,alignItems:'center',justifyContent:'center'}}>
    <View style={{width:size*0.8,height:size*0.22,borderRadius:size*0.11,backgroundColor:'#fff',marginBottom:size*0.12}}/>
    <View style={{flexDirection:'row',gap:size*0.1}}>
      <View style={{width:size*0.2,height:size*0.2,borderRadius:size*0.1,backgroundColor:'#ff5a1f'}}/>
      <View style={{width:size*0.2,height:size*0.2,borderRadius:size*0.1,backgroundColor:'#ff9b3d'}}/>
      <View style={{width:size*0.2,height:size*0.2,borderRadius:size*0.1,backgroundColor:'#ffc07a'}}/>
    </View></View>);
}
const fmt=c=>c.length===6?c.slice(0,3)+' '+c.slice(3):c;

class ErrorBoundary extends React.Component{
  constructor(p){super(p);this.state={err:null};}
  static getDerivedStateFromError(err){return{err};}
  componentDidCatch(err){console.error('ENVI_AUTH_RENDER_ERROR',err&&err.message);}
  render(){
    if(this.state.err)return(<View style={{flex:1,backgroundColor:'#000',padding:24,justifyContent:'center'}}>
      <Text style={{color:'#ff6a24',fontSize:22,fontWeight:'700',marginBottom:12}}>Envi Authenticator hit an error</Text>
      <Text style={{color:'#fafafa',fontSize:15}}>{String(this.state.err&&this.state.err.message||this.state.err)}</Text>
    </View>);
    return this.props.children;
  }
}
export default function App(){
  return(<ErrorBoundary><Main/></ErrorBoundary>);
}
function Main(){
  const [accounts,setAccounts]=useState(DEMO);
  const [selectedId,setSelectedId]=useState(DEMO[0].id);
  const [query,setQuery]=useState('');
  const [now,setNow]=useState(Date.now());
  const [copied,setCopied]=useState(false);
  const [addOpen,setAddOpen]=useState(false);
  const [scanOpen,setScanOpen]=useState(false);
  const [form,setForm]=useState({issuer:'',account:'',secret:''});
  const scanned=useRef(false);

  useEffect(()=>{console.log('ENVI_AUTH_MOUNTED');const t=setInterval(()=>setNow(Date.now()),250);return()=>clearInterval(t);},[]);
  const persist=(next)=>{setAccounts(next);};
  const addAccount=(a)=>{
    const item={...a,id:String(Date.now())};
    const next=[item,...accounts.filter(x=>!x.demo)];
    persist(next);setSelectedId(item.id);setAddOpen(false);setScanOpen(false);
    setForm({issuer:'',account:'',secret:''});
  };
  const submitManual=()=>{
    try{
      const secret=form.secret.trim();
      if(secret.startsWith('otpauth://'))return addAccount(parseOtpAuth(secret));
      base32Decode(secret);
      if(!form.issuer.trim())throw new Error('Give it a name, like GitHub');
      addAccount({issuer:form.issuer.trim(),account:form.account.trim()||'Account',
        secret:secret.toUpperCase().replace(/\s/g,''),period:30,digits:6});
    }catch(e){Alert.alert('Could not add',e.message);}
  };
  const onScan=({data})=>{
    if(scanned.current)return; scanned.current=true;
    try{addAccount(parseOtpAuth(data));}
    catch(e){Alert.alert('Could not add',e.message);setScanOpen(false);}
    setTimeout(()=>scanned.current=false,1500);
  };
  const filtered=useMemo(()=>accounts.filter(a=>
    (a.issuer+' '+a.account).toLowerCase().includes(query.toLowerCase())),[accounts,query]);
  const selected=accounts.find(a=>a.id===selectedId)||filtered[0]||accounts[0];
  const code=selected?fmt(totp(selected.secret,selected.period,selected.digits,now)):'';
  const remain=selected?selected.period-Math.floor(now/1000)%selected.period:30;
  const copy=(c)=>{setCopied(true);setTimeout(()=>setCopied(false),1400);};
  const remove=(a)=>Alert.alert('Remove '+a.issuer+'?','Its code will stop showing here.',[
    {text:'Cancel',style:'cancel'},{text:'Remove',style:'destructive',
     onPress:()=>{const next=accounts.filter(x=>x.id!==a.id);persist(next);
       if(next[0])setSelectedId(next[0].id);}}]);

  return(<SafeAreaView style={s.root}><RNStatusBar barStyle="light-content"/>
    <View style={s.header}>
      <Logo size={36}/>
      <View style={{flex:1}}><Text style={s.title}>Envi Authenticator</Text>
      <Text style={s.sub}>Your codes, kept private.</Text></View>
      <Pressable accessibilityLabel="Add account" style={s.iconBtn} onPress={()=>setAddOpen(true)}>
        <Text style={s.iconText}>+</Text></Pressable>
    </View>
    <TextInput value={query} onChangeText={setQuery} placeholder="Search codes"
      placeholderTextColor={QUIET} style={s.search} autoCapitalize="none"/>
    {selected&&(<Pressable style={s.hero} onPress={()=>copy(code)}>
      <View style={s.heroTop}>
        <View style={s.badge}><Text style={s.badgeText}>{selected.issuer[0]}</Text></View>
        <View style={{flex:1}}><Text style={s.heroIssuer}>{selected.issuer}</Text>
        <Text style={s.heroAccount}>{selected.account}{selected.demo?' · demo':''}</Text></View>
        <Text style={s.next}>{copied?'Copied':'next in '+remain+'s'}</Text>
      </View>
      <Text style={s.heroCode}>{code}</Text>
      <View style={s.track}><View style={[s.bar,{width:(remain/selected.period*100)+'%'}]}/></View>
    </Pressable>)}
    <FlatList data={filtered} keyExtractor={a=>a.id} contentContainerStyle={{paddingBottom:24}}
      ListEmptyComponent={<Text style={s.empty}>No codes yet. Tap + to add one.</Text>}
      renderItem={({item})=>{
        const c=fmt(totp(item.secret,item.period,item.digits,now));
        const active=selected&&item.id===selected.id;
        return(<Pressable style={[s.row,active&&s.rowActive]}
          onPress={()=>{setSelectedId(item.id);copy(c);}}
          onLongPress={()=>remove(item)}>
          <View style={[s.badge,{backgroundColor:HOVER}]}>
            <Text style={[s.badgeText,{color:EMBER}]}>{item.issuer[0]}</Text></View>
          <View style={{flex:1}}><Text style={s.rowIssuer}>{item.issuer}</Text>
          <Text style={s.rowAccount}>{item.account}</Text></View>
          <Text style={[s.rowCode,remain<=5&&{opacity:.45}]}>{c}</Text>
        </Pressable>);}}/>
    <Text style={s.hint}>Tap a code to copy · long-press to remove</Text>

    <Modal visible={addOpen} animationType="slide" transparent onRequestClose={()=>setAddOpen(false)}>
      <View style={s.sheetWrap}><View style={s.sheet}>
        <View style={{alignItems:'center',marginBottom:8}}><Logo size={48}/></View>
        <Text style={s.sheetTitle}>Add account</Text>
        <Pressable style={s.primary} onPress={()=>Alert.alert('QR scan','Coming back after this crash test. Enter the secret below for now.')}><Text style={s.primaryText}>Scan QR code</Text></Pressable>
        <Text style={s.or}>or enter it yourself</Text>
        <TextInput style={s.input} placeholder="Name, e.g. GitHub" placeholderTextColor={QUIET}
          value={form.issuer} onChangeText={v=>setForm({...form,issuer:v})}/>
        <TextInput style={s.input} placeholder="Account, e.g. your email" placeholderTextColor={QUIET}
          value={form.account} onChangeText={v=>setForm({...form,account:v})} autoCapitalize="none"/>
        <TextInput style={s.input} placeholder="Secret key or otpauth:// link" placeholderTextColor={QUIET}
          value={form.secret} onChangeText={v=>setForm({...form,secret:v})}
          autoCapitalize="characters" autoCorrect={false}/>
        <Pressable style={s.primary} onPress={submitManual}><Text style={s.primaryText}>Add code</Text></Pressable>
        <Pressable style={s.ghost} onPress={()=>setAddOpen(false)}><Text style={s.ghostText}>Cancel</Text></Pressable>
      </View></View>
    </Modal>

  </SafeAreaView>);
}
const s=StyleSheet.create({
  root:{flex:1,backgroundColor:BG,paddingHorizontal:20,paddingTop:Platform.OS==='android'?36:8},
  header:{flexDirection:'row',alignItems:'center',gap:12,marginVertical:12},
  title:{color:TEXT,fontSize:20,fontWeight:'600',letterSpacing:-.5},
  sub:{color:QUIET,fontSize:13,marginTop:2},
  iconBtn:{width:44,height:44,borderRadius:12,backgroundColor:HOVER,alignItems:'center',justifyContent:'center'},
  iconText:{color:TEXT,fontSize:26,lineHeight:28},
  search:{height:46,borderRadius:12,backgroundColor:HOVER,color:TEXT,paddingHorizontal:16,fontSize:16,marginBottom:16},
  hero:{backgroundColor:EMBER,borderRadius:22,padding:20,marginBottom:16},
  heroTop:{flexDirection:'row',alignItems:'center',gap:12},
  badge:{width:38,height:38,borderRadius:11,backgroundColor:'#000',alignItems:'center',justifyContent:'center'},
  badgeText:{color:EMBER,fontSize:18,fontWeight:'700'},
  heroIssuer:{color:'#000',fontSize:17,fontWeight:'700'},
  heroAccount:{color:'rgba(0,0,0,.72)',fontSize:13},
  next:{color:'rgba(0,0,0,.72)',fontSize:13,fontWeight:'600'},
  heroCode:{color:'#000',fontSize:64,fontWeight:'600',letterSpacing:-2,textAlign:'center',marginVertical:22,fontVariant:['tabular-nums']},
  track:{height:4,borderRadius:2,backgroundColor:'rgba(0,0,0,.18)',overflow:'hidden'},
  bar:{height:4,backgroundColor:'#000'},
  row:{flexDirection:'row',alignItems:'center',gap:12,minHeight:64,borderRadius:14,paddingHorizontal:14,marginBottom:8},
  rowActive:{backgroundColor:RAISED,borderWidth:1,borderColor:LINE},
  rowIssuer:{color:TEXT,fontSize:16,fontWeight:'600'},
  rowAccount:{color:QUIET,fontSize:13,marginTop:2},
  rowCode:{color:TEXT,fontSize:19,fontWeight:'500',fontVariant:['tabular-nums']},
  empty:{color:QUIET,textAlign:'center',marginTop:40},
  hint:{color:QUIET,fontSize:12,textAlign:'center',paddingVertical:10},
  sheetWrap:{flex:1,justifyContent:'flex-end',backgroundColor:'rgba(0,0,0,.6)'},
  sheet:{backgroundColor:RAISED,borderTopLeftRadius:24,borderTopRightRadius:24,padding:24,paddingBottom:36},
  sheetTitle:{color:TEXT,fontSize:24,fontWeight:'600',textAlign:'center',marginBottom:18},
  input:{height:50,borderRadius:12,backgroundColor:HOVER,color:TEXT,paddingHorizontal:16,fontSize:16,marginBottom:12},
  primary:{height:52,borderRadius:14,backgroundColor:EMBER,alignItems:'center',justifyContent:'center',marginTop:4},
  primaryText:{color:'#000',fontSize:16,fontWeight:'700'},
  or:{color:QUIET,textAlign:'center',marginVertical:16},
  ghost:{height:48,alignItems:'center',justifyContent:'center'},
  ghostText:{color:TEXT,fontSize:16},
  scanBar:{padding:24,backgroundColor:'#000'},
  scanText:{color:TEXT,textAlign:'center',fontSize:16,marginBottom:8},
});
