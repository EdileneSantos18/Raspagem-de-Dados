import { useState, useRef } from "react";

const C = {
  laranja:"#F1570E", azul:"#4DA3E8",
  bg:"#0F1117", card:"#161B27", border:"#1E2535",
  text:"#F0F2F7", muted:"#7A8299", verde:"#4CAF50",
};

function fmtValor(v) {
  const n = parseFloat(String(v??"").replace(/\D/g,""));
  return isNaN(n) ? "—" : "R$ "+n.toLocaleString("pt-BR");
}
function calcM2(item) {
  const a = parseFloat(String(item.area_m2??"").replace(",","."));
  const v = parseFloat(String(item.valor_reais??"").replace(/\D/g,""));
  return (!isNaN(a)&&!isNaN(v)&&a>0) ? Math.round(v/a).toLocaleString("pt-BR") : "—";
}
function parseJSON(txt) {
  if (!txt?.trim()) throw new Error("Resposta vazia");
  const clean = txt.replace(/```json\s*/gi,"").replace(/```\s*/gi,"").trim();
  for (const rx of [/\{[\s\S]*\}/,/\[[\s\S]*\]/]) {
    const m = clean.match(rx);
    if (m) { try { return JSON.parse(m[0]); } catch {} }
  }
  try { return JSON.parse(clean); } catch {}
  throw new Error("JSON inválido: "+txt.slice(0,120).replace(/\n/g," "));
}
function exportCSV(data) {
  const cols = [
    ["#",(d,i)=>i+1],["Endereço/Ref.",d=>d.endereco],["Bairro",d=>d.bairro],
    ["Cidade",d=>d.cidade],["Estado",d=>d.estado],["Área (m²)",d=>d.area_m2],
    ["Valor (R$)",d=>d.valor_reais],["R$/m²",d=>calcM2(d)],
    ["Quartos",d=>d.quartos],["Vagas",d=>d.vagas],["Condomínio",d=>d.condominio_nome],
    ["End. Completo?",d=>d.tem_endereco?"Sim":"Não"],
    ["Contato Nome",d=>d.contato_nome],["Contato Email",d=>d.contato_email],
    ["Contato Tel",d=>d.contato_tel],["Anunciante",d=>d.anunciante],
    ["Descrição",d=>d.descricao],["Link",d=>d.link],
  ];
  const csv=[cols.map(c=>c[0]),...data.map((d,i)=>cols.map(c=>c[1](d,i)))]
    .map(r=>r.map(c=>'"'+String(c??"").replace(/"/g,'""')+'"').join(";")).join("\n");
  const a=document.createElement("a");
  a.href=URL.createObjectURL(new Blob(["\uFEFF"+csv],{type:"text/csv;charset=utf-8;"}));
  a.download="vistapro_amostras.csv"; a.click();
}

// ── gerar queries variadas ─────────────────────────────────
function gerarQueries(cidade, tipo) {
  const c = cidade.replace(" - MG","").replace("-MG","").trim();
  const tipoShort = tipo.toLowerCase().includes("lote") ? "lote terreno" : tipo;
  return [
    // buscas site: diretas
    `site:vivareal.com.br/imovel ${tipoShort} ${c} venda`,
    `site:vivareal.com.br/imovel ${tipoShort} ${c} minas gerais`,
    `site:vivareal.com.br/imovel terreno ${c} condominio fechado venda`,
    `site:vivareal.com.br/imovel lote ${c} condominio venda`,
    `site:vivareal.com.br/imovel terreno-${c.toLowerCase().replace(/ /g,"-")}`,
    `site:vivareal.com.br/imovel lote-terreno ${c}`,
    // buscas gerais com vivareal
    `vivareal.com.br ${tipoShort} ${c} MG venda 2024`,
    `vivareal.com.br ${tipoShort} ${c} MG venda 2025`,
    `vivareal imovel lote ${c} minas gerais condominio`,
    `vivareal terreno ${c} MG venda condominio fechado`,
    // buscas com preço/tamanho (pega subconjuntos diferentes)
    `vivareal lote ${c} 300m2 venda`,
    `vivareal lote ${c} 500m2 venda`,
    `vivareal lote ${c} 1000m2 venda`,
    `vivareal terreno ${c} R$ 80000 venda`,
    `vivareal terreno ${c} R$ 150000 venda`,
    // sem condomínio pra pegar tudo
    `site:vivareal.com.br/imovel ${c} lote`,
    `site:vivareal.com.br/imovel ${c} terreno`,
  ];
}

// ── prompts ────────────────────────────────────────────────
const SYS_LINKS = `Você extrai URLs de anúncios do Viva Real a partir de resultados de busca do Google.
Use web_search com a query fornecida. Examine TODOS os resultados retornados.
Extraia TODAS as URLs que contenham "vivareal.com.br/imovel/" — podem estar nos títulos, descrições ou URLs dos resultados.
Retorne SOMENTE este JSON sem texto extra:
{"links":["https://www.vivareal.com.br/imovel/URL1","https://www.vivareal.com.br/imovel/URL2"]}
Se não encontrar nenhuma URL do Viva Real, retorne {"links":[]}.`;

const SYS_IMOVEL = `Você extrai dados completos de um anúncio imobiliário do Viva Real.
Use web_search para acessar a URL do anúncio.
Para o telefone: procure em links tel:, atributos data-phone, data-telephone, número após "Ligar", após "Ver telefone", ou no rodapé da imobiliária.
Retorne SOMENTE este JSON sem texto extra:
{
  "endereco": "rua e número se disponível, ou nome do condomínio",
  "bairro": "nome do bairro",
  "cidade": "nome da cidade",
  "estado": "sigla UF",
  "area_m2": 300,
  "valor_reais": 150000,
  "quartos": 0,
  "banheiros": 0,
  "vagas": 0,
  "condominio_nome": null,
  "tem_endereco": false,
  "contato_nome": "Maria",
  "contato_email": "email@x.com",
  "contato_tel": "(31) 99999-9999",
  "anunciante": "Imobiliária X",
  "descricao": "Breve descrição",
  "link": "URL_ACESSADA"
}
Use null para campos indisponíveis.`;

async function apiCall(system, msg) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({
      model:"claude-sonnet-4-20250514", max_tokens:4000, system,
      tools:[{type:"web_search_20250305",name:"web_search"}],
      messages:[{role:"user",content:msg}],
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message||"Erro API "+r.status);
  const txt=(j.content||[]).filter(b=>b.type==="text").map(b=>b.text).join("\n");
  if (!txt.trim()) throw new Error("Sem texto. Stop: "+j.stop_reason);
  return txt;
}

const COLS = [
  {k:"endereco",       l:"Endereço / Referência", w:200},
  {k:"bairro",         l:"Bairro",                w:110},
  {k:"area_m2",        l:"m²",                    w:55},
  {k:"valor",          l:"Valor",                 w:120, render:d=><span style={{color:C.laranja,fontWeight:700}}>{fmtValor(d.valor_reais)}</span>},
  {k:"vm2",            l:"R$/m²",                 w:80,  render:d=>calcM2(d)},
  {k:"quartos",        l:"Qtos",                  w:45},
  {k:"vagas",          l:"Vagas",                 w:50},
  {k:"condominio_nome",l:"Condomínio",             w:140},
  {k:"tem_endereco",   l:"End?",                  w:55,  render:d=><span style={{color:d.tem_endereco?C.verde:C.muted,fontSize:11}}>{d.tem_endereco?"✓ rua":"cond."}</span>},
  {k:"contato_nome",   l:"Contato",               w:110},
  {k:"contato_email",  l:"Email",                 w:160},
  {k:"contato_tel",    l:"Tel",                   w:120},
  {k:"anunciante",     l:"Anunciante",             w:150},
  {k:"link",           l:"Link",                  w:45,  render:d=>d.link?<a href={d.link} target="_blank" rel="noreferrer" style={{color:C.azul}} onClick={e=>e.stopPropagation()}>🔗</a>:"—"},
];

export default function App() {
  const [cidade, setCidade] = useState("Esmeraldas - MG");
  const [tipo,   setTipo]   = useState("lote terreno condomínio fechado");
  const [meta,   setMeta]   = useState(45);
  const [phase,  setPhase]  = useState(0);
  const [links,  setLinks]  = useState([]);
  const [data,   setData]   = useState([]);
  const [logs,   setLogs]   = useState([]);
  const [prog,   setProg]   = useState({cur:0,total:0,label:""});
  const [error,  setError]  = useState("");
  const [sel,    setSel]    = useState(null);
  const abort   = useRef(false);
  const logBox  = useRef(null);
  const allLinksRef = useRef([]);

  function log(m) {
    setLogs(p=>[...p,m]);
    setTimeout(()=>{ if(logBox.current) logBox.current.scrollTop=logBox.current.scrollHeight; },50);
  }

  async function start() {
    abort.current=false;
    setPhase(1); setError(""); setLinks([]); setData([]); setLogs([]); setSel(null);
    setProg({cur:0,total:0,label:""}); allLinksRef.current=[];

    const queries = gerarQueries(cidade, tipo);
    log(`📋 FASE 1 — ${queries.length} buscas para encontrar links`);
    log(`🎯 Meta: ${meta} amostras | Cidade: ${cidade} | Tipo: ${tipo}`);
    setProg({cur:0,total:queries.length,label:"Coletando links"});

    // ── FASE 1 ──────────────────────────────────────────
    for (let i=0; i<queries.length; i++) {
      if (abort.current) break;
      setProg({cur:i+1,total:queries.length,label:"Coletando links"});
      const q = queries[i];
      log(`🔍 [${i+1}/${queries.length}] ${q.slice(0,65)}...`);
      try {
        const txt = await apiCall(SYS_LINKS, `Pesquise: "${q}" — extraia TODAS as URLs vivareal.com.br/imovel/ dos resultados.`);
        const parsed = parseJSON(txt);
        const novos = (parsed.links||[]).filter(l=>l.includes("/imovel/") && !allLinksRef.current.includes(l));
        allLinksRef.current = [...allLinksRef.current, ...novos];
        setLinks([...allLinksRef.current]);
        log(`✓ +${novos.length} novos links | Total acumulado: ${allLinksRef.current.length}`);
      } catch(e) {
        log(`⚠ Busca ${i+1} falhou: ${e.message.slice(0,70)}`);
      }
      await new Promise(r=>setTimeout(r,600));

      // Se já tem links suficientes, pode avançar
      if (allLinksRef.current.length >= meta * 1.5) {
        log(`🎯 ${allLinksRef.current.length} links coletados — suficiente para a meta!`);
        break;
      }
    }

    if (!allLinksRef.current.length) {
      setError("Nenhum link encontrado. Tente ajustar a cidade ou tipo de imóvel.");
      setPhase(0); return;
    }

    const finalLinks = allLinksRef.current.slice(0, Math.max(meta + 20, 80));
    setLinks(finalLinks);
    log(`✅ Fase 1 concluída: ${finalLinks.length} links únicos`);

    if (abort.current) { setPhase(0); return; }

    // ── FASE 2 ──────────────────────────────────────────
    setPhase(2);
    log("─────────────────────────────────────────");
    log(`🏠 FASE 2 — Extraindo dados de ${finalLinks.length} imóveis...`);
    setProg({cur:0,total:finalLinks.length,label:"Extraindo dados"});

    for (let i=0; i<finalLinks.length; i++) {
      if (abort.current) break;
      const lk = finalLinks[i];
      setProg({cur:i+1,total:finalLinks.length,label:"Extraindo dados"});
      const slug = lk.replace("https://www.vivareal.com.br/imovel/","").slice(0,45);
      log(`🔍 [${i+1}/${finalLinks.length}] ${slug}`);
      try {
        const txt = await apiCall(SYS_IMOVEL, `Acesse este anúncio e retorne JSON com TODOS os dados incluindo telefone: ${lk}`);
        const item = parseJSON(txt);
        if (typeof item!=="object"||Array.isArray(item)) throw new Error("Não é objeto");
        item.link = item.link||lk;
        setData(prev=>[...prev,item]);
        const ref = (item.endereco||item.bairro||"?").slice(0,30);
        const tel = item.contato_tel ? `📞 ${item.contato_tel}` : "sem tel";
        log(`✓ ${item.tem_endereco?"rua":"cond"} | ${ref} | ${item.area_m2??'?'}m² | ${fmtValor(item.valor_reais)} | ${tel}`);
      } catch(e) {
        log(`⚠ Item ${i+1}: ${e.message.slice(0,70)}`);
      }
      await new Promise(r=>setTimeout(r,700));
    }
    log(`✅ Concluído! ${data.length+1} imóveis extraídos.`);
    setPhase(0);
  }

  function stop() { abort.current=true; setPhase(0); log("⛔ Interrompido pelo usuário"); }

  const pct = prog.total>0 ? Math.round((prog.cur/prog.total)*100) : 0;
  const running = phase>0;

  return (
    <div style={{minHeight:"100vh",background:C.bg,color:C.text,fontFamily:"'DM Mono','Courier New',monospace"}}>

      <div style={{background:C.card,borderBottom:`2px solid ${C.laranja}`,padding:"18px 28px",display:"flex",alignItems:"center",gap:14}}>
        <div style={{width:8,height:36,background:C.laranja,borderRadius:2}}/>
        <div>
          <div style={{fontSize:16,fontWeight:700,letterSpacing:"0.06em"}}>VISTAPRO</div>
          <div style={{fontSize:10,color:C.muted,letterSpacing:"0.14em",textTransform:"uppercase"}}>Extrator de Amostras · Viva Real</div>
        </div>
        <div style={{marginLeft:"auto",display:"flex",gap:10,alignItems:"center"}}>
          {links.length>0 && <span style={{fontSize:11,color:C.muted,border:`1px solid ${C.border}`,borderRadius:5,padding:"2px 10px"}}>{links.length} links</span>}
          {data.length>0 && <div style={{background:C.laranja+"22",border:`1px solid ${C.laranja}`,borderRadius:6,padding:"3px 12px",fontSize:12,color:C.laranja,fontWeight:700}}>{data.length} imóveis</div>}
        </div>
      </div>

      <div style={{padding:"24px 28px",maxWidth:1600,margin:"0 auto"}}>

        {/* controles */}
        <div style={{background:C.card,border:`1px solid ${C.border}`,borderRadius:10,padding:20,marginBottom:20}}>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr auto",gap:14,marginBottom:14}}>
            <div>
              <div style={{fontSize:10,color:C.muted,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:6}}>Cidade / Localização</div>
              <input value={cidade} onChange={e=>setCidade(e.target.value)} disabled={running}
                placeholder="ex: Esmeraldas - MG"
                style={{width:"100%",background:C.bg,border:`1px solid ${C.border}`,borderRadius:7,padding:"10px 14px",color:C.text,fontSize:12,outline:"none",fontFamily:"inherit"}}/>
            </div>
            <div>
              <div style={{fontSize:10,color:C.muted,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:6}}>Tipo de Imóvel</div>
              <input value={tipo} onChange={e=>setTipo(e.target.value)} disabled={running}
                placeholder="ex: lote terreno condomínio fechado"
                style={{width:"100%",background:C.bg,border:`1px solid ${C.border}`,borderRadius:7,padding:"10px 14px",color:C.text,fontSize:12,outline:"none",fontFamily:"inherit"}}/>
            </div>
            <div>
              <div style={{fontSize:10,color:C.muted,letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:6}}>Meta de amostras</div>
              <select value={meta} onChange={e=>setMeta(Number(e.target.value))} disabled={running}
                style={{background:C.bg,border:`1px solid ${C.border}`,borderRadius:7,padding:"10px 14px",color:C.text,fontSize:12,outline:"none",fontFamily:"inherit",cursor:"pointer"}}>
                <option value={20}>20 amostras</option>
                <option value={45}>45 amostras</option>
                <option value={60}>60 amostras</option>
                <option value={80}>80 amostras</option>
                <option value={999}>Máximo possível</option>
              </select>
            </div>
          </div>

          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
            <div style={{fontSize:11,color:C.muted}}>
              {gerarQueries(cidade,tipo).length} buscas Google serão feitas para maximizar os resultados
            </div>
            {!running
              ? <button onClick={start} style={{background:C.laranja,color:"#fff",border:"none",borderRadius:7,padding:"11px 28px",fontWeight:700,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>▶ Iniciar Extração</button>
              : <button onClick={stop} style={{background:"#c0392b",color:"#fff",border:"none",borderRadius:7,padding:"11px 28px",fontWeight:700,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>⛔ Parar</button>
            }
          </div>

          {/* progresso */}
          {(running||data.length>0) && (
            <div style={{marginTop:14}}>
              <div style={{display:"flex",gap:10,marginBottom:12}}>
                {[{n:1,l:"Coletar Links (Google)"},{n:2,l:"Extrair Dados"}].map(({n,l})=>(
                  <div key={n} style={{flex:1,background:phase===n?C.laranja+"18":C.bg,border:`1px solid ${phase===n?C.laranja:C.border}`,borderRadius:7,padding:"8px 14px",display:"flex",gap:10,alignItems:"center"}}>
                    <div style={{width:22,height:22,borderRadius:"50%",background:phase>n?C.verde:phase===n?C.laranja:C.border,display:"flex",alignItems:"center",justifyContent:"center",fontSize:10,fontWeight:700,color:"#fff",flexShrink:0}}>
                      {phase>n?"✓":n}
                    </div>
                    <div>
                      <div style={{fontSize:11,fontWeight:600,color:phase>=n?C.text:C.muted}}>{l}</div>
                      {phase===n && <div style={{fontSize:10,color:C.muted}}>{prog.cur}/{prog.total} · {pct}%</div>}
                    </div>
                  </div>
                ))}
              </div>
              {running && prog.total>0 && (
                <div style={{background:C.border,borderRadius:4,height:6,marginBottom:12}}>
                  <div style={{background:C.laranja,width:pct+"%",height:"100%",borderRadius:4,transition:"width 0.3s"}}/>
                </div>
              )}
            </div>
          )}

          {logs.length>0 && (
            <div ref={logBox} style={{background:C.bg,border:`1px solid ${C.border}`,borderRadius:6,padding:"10px 12px",maxHeight:160,overflowY:"auto"}}>
              {logs.map((l,i)=>(
                <div key={i} style={{fontSize:11,color:i>=logs.length-3?C.text:C.muted,marginBottom:2,lineHeight:1.5,wordBreak:"break-word"}}>{l}</div>
              ))}
            </div>
          )}

          {error && <div style={{marginTop:10,fontSize:12,color:"#e74c3c",background:"#e74c3c11",border:"1px solid #e74c3c33",borderRadius:6,padding:"10px 14px",wordBreak:"break-word"}}>⚠ {error}</div>}
        </div>

        {/* tabela */}
        {data.length>0 && (
          <>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}>
              <div style={{fontSize:10,color:C.muted,letterSpacing:"0.1em",textTransform:"uppercase"}}>
                {data.length} imóveis ·{" "}
                <span style={{color:C.verde}}>{data.filter(d=>d.tem_endereco).length} com rua</span>{" · "}
                {data.filter(d=>!d.tem_endereco).length} só condomínio{" · "}
                <span style={{color:C.azul}}>{data.filter(d=>d.contato_tel).length} com telefone</span>
              </div>
              <button onClick={()=>exportCSV(data)} style={{background:"transparent",border:`1px solid ${C.azul}`,color:C.azul,borderRadius:6,padding:"5px 16px",fontWeight:600,fontSize:11,cursor:"pointer",fontFamily:"inherit"}}>
                ↓ Exportar CSV
              </button>
            </div>

            <div style={{overflowX:"auto",borderRadius:10,border:`1px solid ${C.border}`}}>
              <table style={{width:"100%",borderCollapse:"collapse",fontSize:11}}>
                <thead>
                  <tr style={{background:C.laranja+"15",borderBottom:`2px solid ${C.laranja}44`}}>
                    <th style={{padding:"10px 8px",color:C.muted,fontWeight:600,fontSize:10,textTransform:"uppercase"}}>#</th>
                    {COLS.map(c=><th key={c.k} style={{padding:"10px 8px",textAlign:"left",color:C.muted,fontWeight:600,fontSize:10,textTransform:"uppercase",whiteSpace:"nowrap"}}>{c.l}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {data.map((item,i)=>(
                    <tr key={i} onClick={()=>setSel(sel===i?null:i)}
                      style={{background:sel===i?C.laranja+"0F":i%2===0?C.card:C.bg,borderBottom:`1px solid ${C.border}`,cursor:"pointer"}}>
                      <td style={{padding:"9px 8px",textAlign:"center",color:C.muted,fontWeight:700,fontSize:10}}>{i+1}</td>
                      {COLS.map(c=>(
                        <td key={c.k} style={{padding:"9px 8px",maxWidth:c.w,whiteSpace:c.k==="endereco"?"normal":"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>
                          {c.render?c.render(item):(item[c.k]??"—")}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {sel!==null&&data[sel]&&(
              <div style={{marginTop:10,background:C.card,border:`1px solid ${C.laranja}44`,borderRadius:8,padding:"16px 20px"}}>
                <div style={{fontSize:10,color:C.muted,textTransform:"uppercase",letterSpacing:"0.08em",marginBottom:12}}>Amostra {sel+1} · Detalhes</div>
                <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(200px,1fr))",gap:"10px 24px"}}>
                  {[["Endereço",data[sel].endereco],["Bairro",data[sel].bairro],
                    ["Cidade/UF",(data[sel].cidade??"")+(data[sel].estado?" - "+data[sel].estado:"")],
                    ["Área",data[sel].area_m2?data[sel].area_m2+" m²":null],
                    ["Valor",fmtValor(data[sel].valor_reais)],["R$/m²",calcM2(data[sel])],
                    ["Quartos",data[sel].quartos!=null?String(data[sel].quartos):null],
                    ["Vagas",data[sel].vagas!=null?String(data[sel].vagas):null],
                    ["Condomínio",data[sel].condominio_nome],
                    ["Contato",data[sel].contato_nome],["Email",data[sel].contato_email],
                    ["📞 Telefone",data[sel].contato_tel],["Anunciante",data[sel].anunciante]
                  ].map(([l,v])=>v?(
                    <div key={l}><div style={{fontSize:9,color:C.muted,textTransform:"uppercase",marginBottom:2}}>{l}</div><div style={{fontSize:12}}>{v}</div></div>
                  ):null)}
                  {data[sel].descricao&&(
                    <div style={{gridColumn:"1/-1"}}>
                      <div style={{fontSize:9,color:C.muted,textTransform:"uppercase",marginBottom:2}}>Descrição</div>
                      <div style={{fontSize:12,lineHeight:1.6}}>{data[sel].descricao}</div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}

        {!running&&!data.length&&!logs.length&&(
          <div style={{textAlign:"center",padding:"40px 20px",color:C.muted}}>
            <div style={{fontSize:32,marginBottom:12,opacity:0.2}}>⌕</div>
            <div style={{fontSize:13,marginBottom:16}}>Configure e clique em Iniciar Extração</div>
            <div style={{display:"flex",justifyContent:"center",gap:16,flexWrap:"wrap"}}>
              {[["17 buscas Google","para maximizar links"],["Extrai telefone","de cada anúncio"],["Meta configurável","20 / 45 / 60 / 80"],["Exporta CSV","18 colunas"]].map(([t,s])=>(
                <div key={t} style={{background:C.card,border:`1px solid ${C.border}`,borderRadius:8,padding:"12px 18px",minWidth:130}}>
                  <div style={{color:C.laranja,fontWeight:700,fontSize:12,marginBottom:4}}>{t}</div>
                  <div style={{fontSize:11,color:C.muted}}>{s}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      <style>{`input::placeholder{color:#2A3145;}select option{background:#161B27;}*{box-sizing:border-box;}`}</style>
    </div>
  );
}
