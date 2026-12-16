// GERADO por scripts/gerar-painel-alerta.mjs a partir do index.html. Não edite à mão.

    // Painel "📡 Hoje" do Banco de Ponto: situação de cada colaborador no dia a partir das batidas
    // automáticas (tabela batidas_ponto, alimentada pelo agente-ponto). Bloco puro (sem React,
    // Supabase ou DOM), testado em scripts/pontovivo.test.mjs.
    var PV_TOLERANCIA = 10; // mesma regra da Folha: atraso = mais de 10 min na entrada ou na volta do almoço
    var PV_ORDEM = { ausente:0, atrasado:1, aguardando:2, sem_escala:3, presente:4, atestado_meio:5, atestado:6, ferias:7, folga:8 };

    function pvNorm(n){ return String(n||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toUpperCase().replace(/\s+/g,' ').trim(); }
    function pvCpf(c){ var d=String(c||'').replace(/\D/g,''); return d.length>=9&&d.length<=11 ? d.padStart(11,'0') : ''; }
    // "08:05" → 485. Vazio, "00:00" ou inválido → null (sem horário previsto).
    function pvMin(h){
      var m=/^(\d{1,2}):(\d{2})/.exec(String(h||'').trim());
      if(!m) return null;
      var v=parseInt(m[1],10)*60+parseInt(m[2],10);
      return v>0 ? v : null;
    }
    function pvDow(iso){ return new Date(iso+'T12:00:00').getDay(); }

    // Escala prevista por colaborador e dia da semana, tirada do último CSV do iPonto importado
    // (registros_ponto.previsto_*): para cada dia da semana vale o registro mais recente com entrada.
    // Retorna { NOME_NORMALIZADO: { 0..6: {e1,s1,e2,s2,data} } }.
    function pvEscalaPorColab(registros){
      var mapa={};
      (registros||[]).forEach(function(r){
        if(pvMin(r.previsto_e1)==null||!r.data) return;
        var k=pvNorm(r.colaborador_nome), dw=pvDow(r.data);
        if(!mapa[k]) mapa[k]={};
        var atual=mapa[k][dw];
        if(!atual||r.data>atual.data) mapa[k][dw]={e1:r.previsto_e1,s1:r.previsto_s1||'',e2:r.previsto_e2||'',s2:r.previsto_s2||'',data:r.data};
      });
      return mapa;
    }

    // Jornada que valia em `iso`: a linha mais recente do histórico (c.horarios) com início até essa data;
    // sem histórico, a jornada atual do cadastro. Protege folha/ponto de datas antes de uma mudança.
    function pvJornadaEm(c, iso){
      var h=(c&&c.horarios)||[], melhor=null;
      for(var i=0;i<h.length;i++){
        if(h[i].vigencia_inicio<=iso && (!melhor||h[i].vigencia_inicio>melhor.vigencia_inicio)) melhor=h[i];
      }
      return (melhor&&melhor.jornada) || (c&&c.jornada) || 'SEG-SAB';
    }

    // Horário previsto em `iso`: de segunda a sexta, uma mudança de horário cadastrada no app (linha depois
    // da base) manda sobre a escala do CSV do iPonto, que só muda quando um CSV novo é importado.
    // Antes da mudança, no sábado ou sem horário cadastrado, vale a escala. Intervalo em texto livre mantém o da escala.
    function pvPrevistoEm(c, iso, escala){
      var dw=pvDow(iso), h=(c&&c.horarios)||[], melhor=null;
      if(dw<1||dw>5) return escala;
      for(var i=0;i<h.length;i++){
        if(h[i].vigencia_inicio<=iso && (!melhor||h[i].vigencia_inicio>melhor.vigencia_inicio)) melhor=h[i];
      }
      if(!melhor || melhor.vigencia_inicio<='2000-01-01' || pvMin(melhor.entrada)==null) return escala;
      var iv=/^(\d{1,2}:\d{2}) às (\d{1,2}:\d{2})$/.exec(String(melhor.intervalo||'')), e=escala||{};
      return { e1:melhor.entrada, s1:iv?iv[1]:(e.s1||''), e2:iv?iv[2]:(e.e2||''), s2:melhor.saida||e.s2||'' };
    }

    function pvFolga(iso, jornada, feriadosSet){
      var dw=pvDow(iso);
      return dw===0 || (jornada==='SEG-SEX' && dw===6) || !!(feriadosSet && feriadosSet.has(iso));
    }

    // Situação de um colaborador no dia.
    //   batidas: ['HH:MM', ...] em ordem; previsto: {e1,s1,e2,s2} ou null; ausencia: 'atestado' |
    //   'atestado_meio' | 'ferias' | null; agoraMin: minutos desde 00:00 (só conta se ehHoje).
    // Retorna { status, situacao, atrasoMin, atrasoTipo, extra }.
    function pvStatus(o){
      var bat=o.batidas||[], n=bat.length, prev=o.previsto||null;
      var tol=o.tolerancia==null?PV_TOLERANCIA:o.tolerancia;
      var e1=prev?pvMin(prev.e1):null, e2=prev?pvMin(prev.e2):null, s1=prev?pvMin(prev.s1):null;
      if(n===0){
        if(o.ausencia) return {status:o.ausencia};
        if(o.folga) return {status:'folga'};
        if(e1==null) return {status:'sem_escala'};
        if(o.ehHoje && o.agoraMin<=e1+tol) return {status:'aguardando'};
        return {status:'ausente'};
      }
      var r={status:'presente', situacao:'', atrasoMin:0, atrasoTipo:null, extra:!!o.folga};
      if(n%2===1) r.situacao = o.ehHoje ? 'trabalhando' : 'incompleto';
      else if(n===2 && e2!=null) r.situacao = o.ehHoje ? 'intervalo' : 'incompleto';
      else r.situacao='saiu';
      if(o.folga) return r; // trabalhou em folga/feriado: não há atraso a medir
      if(o.ausencia==='atestado'||o.ausencia==='atestado_meio') return r; // atraso coberto por atestado
      var b1=pvMin(bat[0]);
      if(e1!=null && b1!=null && b1>e1+tol){ r.atrasoMin=b1-e1; r.atrasoTipo='entrada'; }
      if(e2!=null){
        // Saída e volta do almoço podem ser deslocadas pela demanda do trabalho: o que conta é
        // respeitar a duração prevista do intervalo (s1→e2), não bater exatamente no horário previsto.
        var b2=n>=2?pvMin(bat[1]):null;
        var durPrevista = (b2!=null && s1!=null) ? e2-s1 : null;
        var b3=n>=3?pvMin(bat[2]):null;
        var volta;
        if(durPrevista!=null) volta = b3!=null ? (b3-b2)-durPrevista : (n===2 && o.ehHoje && o.agoraMin!=null ? (o.agoraMin-b2)-durPrevista : 0);
        else volta = b3!=null ? b3-e2 : (n===2 && o.ehHoje && o.agoraMin!=null ? o.agoraMin-e2 : 0);
        if(volta>tol && volta>r.atrasoMin){ r.atrasoMin=volta; r.atrasoTipo = b3!=null ? 'almoco' : 'almoco_pendente'; }
      }
      if(r.atrasoMin>0) r.status='atrasado';
      return r;
    }

    // Monta o painel do dia.
    //   colabs: [{nome,cpf,jornada,horarios?}]; batidas: [{cpf,pis,hora}] do dia; escalas: pvEscalaPorColab();
    //   ausencias: { NOME_NORMALIZADO: { iso: status } }; feriadosSet: Set de 'AAAA-MM-DD'.
    // Retorna { linhas:[{nome,cpf,batidas,previsto,...pvStatus}], naoIdentificadas:[{id,horas}], resumo }.
    function pvMontarPainel(o){
      var porCpf={}, naoId={};
      (o.batidas||[]).forEach(function(b){
        var c=pvCpf(b.cpf);
        if(c){ (porCpf[c]=porCpf[c]||[]).push(b.hora); return; }
        var id=b.pis?('PIS '+b.pis):'sem identificação';
        (naoId[id]=naoId[id]||[]).push(b.hora);
      });
      var usados={}, dw=pvDow(o.iso);
      var linhas=(o.colabs||[]).map(function(c){
        var cpf=pvCpf(c.cpf), k=pvNorm(c.nome);
        var bat=cpf&&porCpf[cpf]?porCpf[cpf].slice().sort():[];
        if(cpf&&porCpf[cpf]) usados[cpf]=true;
        var previsto=pvPrevistoEm(c, o.iso, (o.escalas&&o.escalas[k]&&o.escalas[k][dw])||null);
        var aus=(o.ausencias&&o.ausencias[k]&&o.ausencias[k][o.iso])||null;
        var st=pvStatus({batidas:bat, previsto:previsto, ausencia:aus, folga:pvFolga(o.iso,pvJornadaEm(c,o.iso),o.feriadosSet),
          agoraMin:o.agoraMin, ehHoje:o.ehHoje, tolerancia:o.tolerancia});
        return Object.assign({nome:c.nome, cpf:cpf, semCpf:!cpf, batidas:bat, previsto:previsto}, st);
      });
      Object.keys(porCpf).forEach(function(c){ if(!usados[c]) naoId['CPF '+c]=porCpf[c].slice().sort(); });
      linhas.sort(function(a,b){ return (PV_ORDEM[a.status]-PV_ORDEM[b.status]) || a.nome.localeCompare(b.nome,'pt-BR'); });
      var resumo={};
      linhas.forEach(function(l){ resumo[l.status]=(resumo[l.status]||0)+1; });
      return {
        linhas:linhas,
        naoIdentificadas:Object.keys(naoId).sort().map(function(id){ return {id:id, horas:naoId[id].slice().sort()}; }),
        resumo:resumo
      };
    }
    // A leitura do relógio está em dia? Sem isso, "não bateu" pode ser só o PC da fábrica desligado.
    function pvLeituraConfiavel(agentes, agoraMs){
      return (agentes||[]).length>0 && agentes.every(function(a){
        return !a.ultimo_erro && !!a.ultimo_contato && agoraMs-new Date(a.ultimo_contato).getTime()<=20*60000;
      });
    }
    
      function calcularFeriadosBR(ano) {
        const a=ano%19,b=Math.floor(ano/100),c=ano%100,d=Math.floor(b/4),e=b%4;
        const f=Math.floor((b+8)/25),g=Math.floor((b-f+1)/3);
        const h=(19*a+b-d-g+15)%30,i=Math.floor(c/4),k=c%4;
        const l=(32+2*e+2*i-h-k)%7,m=Math.floor((a+11*h+22*l)/451);
        const mes=Math.floor((h+l-7*m+114)/31),dia=((h+l-7*m+114)%31)+1;
        const pascoa=new Date(ano,mes-1,dia);
        const add=(d,n)=>{const r=new Date(d);r.setDate(r.getDate()+n);return r;};
        const fmt=(d)=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
        return {
          [`${ano}-01-01`]:"Confraternização Universal",
          [fmt(add(pascoa,-48))]:"Segunda de Carnaval",
          [fmt(add(pascoa,-47))]:"Terça de Carnaval",
          [fmt(add(pascoa,-2))]:"Sexta-Feira Santa",
          [`${ano}-04-21`]:"Tiradentes",
          [`${ano}-05-01`]:"Dia do Trabalho",
          [fmt(add(pascoa,60))]:"Corpus Christi",
          [`${ano}-09-07`]:"Independência do Brasil",
          [`${ano}-10-12`]:"Nossa Sra. Aparecida",
          [`${ano}-11-02`]:"Finados",
          [`${ano}-11-15`]:"Proclamação da República",
          [`${ano}-11-20`]:"Consciência Negra",
          [`${ano}-12-25`]:"Natal"
        };
      }

export { pvNorm, pvCpf, pvEscalaPorColab, pvJornadaEm, pvMontarPainel, pvLeituraConfiavel, calcularFeriadosBR };
