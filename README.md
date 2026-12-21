# StressTestAPI

Aplicação web para medir a capacidade das APIs (teste de carga e estresse), com cadastro de APIs no estilo Postman,
perfis de autenticação, fontes de dados em planilha/CSV, roteiros automáticos e relatórios exportáveis em HTML.

Node.js 20+ sem framework (servidor HTTP nativo, front-end em JavaScript puro). A única dependência é `exceljs`,
usada para ler as planilhas.

## Estrutura do projeto

```
server.js                 servidor web (API REST + arquivos estáticos) e orquestração dos testes
lib/
  runner.js               motor de carga (modelo aberto, estágios, agregação por segundo)
  worker.js               threads de disparo (worker_threads), divididas por TPS
  request.js              cadastro de APIs/domínios/pastas, variáveis {{...}} e montagem das requisições
  auth.js, token.js       perfis de autenticação (OAuth2, Basic, API Key, Bearer, mTLS) e renovação de token
  sources.js, massa.js    fontes de dados (.xlsx/.csv): leitura, colunas, campos tratados e filtros
  checks.js               validação das respostas 2xx (regras por API)
  analysis.js             análise do teste: capacidade, saturação, ruptura, retries, achados
  script.js               roteiros (vários testes em sequência)
  rehearsal.js            modo de ensaio (mock local configurável)
  mock-server.mjs         servidor mock usado pelo ensaio
  keepawake.js            impede a suspensão da máquina durante o teste
  apis.js                 limites do APIM e respostas funcionais padrão
public/                   interface web (index.html, app.js, apis.js, auth.js, sources.js, onboarding.js)
  report.js, report.css   relatório (usado na tela e embutido no HTML exportado)
  shared/plan.js          modalidades e cálculo dos estágios (compartilhado com o servidor)
tools/
  selftest.mjs            autoteste do gerador
  selftest-mock.mjs       mock HTTPS em cluster usado pelo autoteste
data/                     estado da aplicação (criado na primeira execução)
fonte/                    planilhas e CSV das fontes de dados
```

Arquivos em `data/`:

| Arquivo / pasta | Conteúdo |
|---|---|
| `apis.json` | APIs cadastradas (método, URL, params, headers, body, variáveis, validação, SLA, rate limit) |
| `apps.json` | Domínios, pastas e API Gateway de cada domínio |
| `auth-profiles.json` | Perfis de autenticação, **sem segredos** |
| `sources.json` | Cadastro das fontes de dados (só a configuração) |
| `functional-rules.json` | Respostas funcionais (ex.: 412 EC008) |
| `apim-limits.json` | Levantamento inicial dos limites do APIM (migrado para os domínios na primeira execução) |
| `tests/T*.json`, `tests/T*.csv` | Cada teste: resumo/análise em JSON e todas as requisições em CSV |
| `scripts/R*.json` | Cada roteiro executado |

## Como rodar

```bash
npm install
npm start            # http://127.0.0.1:8090
```

Variáveis de ambiente opcionais:

| Variável | Padrão | Uso |
|---|---|---|
| `PORT` | `8090` | Porta HTTP |
| `HOST` | `127.0.0.1` | Interface; use `0.0.0.0` para expor na rede |
| `FONTE_DIR` | `fonte/` | Pasta das fontes de dados |
| `MASSA_FILE` | planilha em `fonte/` | Planilha usada para criar a fonte "Massa padrão" **só na primeira execução** (quando `data/sources.json` não existe) |
| `STO_IN_DOCKER` | - | `1` indica que roda em container (desliga o bloqueio de suspensão); já definido no Dockerfile |

Numa instalação nova não há massa: a fonte "Massa padrão" é cadastrada apontando para o nome de `MASSA_FILE` e fica com erro
de arquivo não encontrado até a planilha ser enviada pela aba **Fontes** (Enviar arquivo). Um arquivo enviado com esse mesmo nome
é lido pela fonte na hora; com outro nome, edite a fonte (ou crie outra) e escolha o arquivo enviado.

### Rodar no Docker

```bash
docker compose up -d --build     # sobe em http://127.0.0.1:8090
docker compose logs -f           # acompanha o log (Ctrl+C sai do log, o app continua)
docker compose down              # desliga
```

- As pastas `data/` (histórico, roteiros, regras, cadastro de fontes) e `fonte/` (planilhas e CSV) entram por volume: o Docker usa
  o mesmo histórico do `npm start`, e nada disso fica dentro da imagem. Para trocar uma planilha, envie pela aba Fontes ou
  substitua o arquivo e clique em Recarregar arquivo.
- A porta só é publicada em 127.0.0.1 (esta máquina).
- O container precisa alcançar o APIM e o login da Microsoft: com VPN no Windows, confira com um Smoke antes da janela.
- Dentro do Docker o app não consegue impedir a suspensão da máquina: deixe o Windows configurado para não suspender.
- Não rode o `npm start` e o Docker ao mesmo tempo: os dois usam a porta 8090 e a mesma pasta `data/`.

### Autoteste do gerador (rode antes da janela de teste)

```bash
npm run selftest -- 500 60 300   # TPS por API, duração (s), latência simulada do mock (ms)
```

Sobe um mock HTTPS local das 3 APIs em processos separados e mede se esta máquina sustenta a carga
(3 x 500 = 1.500 req/s): vazão por API, atraso do gerador, CPU e memória. Resultado APROVADO significa que
o gargalo medido no teste real será do ambiente, e não do notebook. Não mede VPN, WAF nem link.
Para simular API lenta (muitas requisições simultâneas): `npm run selftest -- 500 30 2000`.
O autoteste lê a planilha de `MASSA_FILE`, não as fontes cadastradas: informe a planilha enviada, ex.: `MASSA_FILE=fonte/MinhaMassa.xlsx npm run selftest -- 500 60 300`.

## Fluxo de uso

O topo de **Novo teste** traz um **guia de primeiros passos**: confere o cadastro na ordem de uso (fonte de dados, domínio,
APIs, credenciais e envio de conferência pelo botão Enviar) e aponta o próximo passo. Some quando tudo está pronto e pode
ser ocultado. No navegador fica salvo só o que não é secreto (quais APIs já tiveram um Enviar com 2xx válido e se o guia foi ocultado).

1. **Credenciais**: cadastre os perfis de autenticação (veja abaixo). Em **Novo teste**, escolha o perfil de cada API,
   digite os segredos pedidos e clique em "Testar credencial" (para OAuth2 mostra o appid/azp, que é a chave do rate limit).
2. Escolha as APIs, a modalidade e os critérios. O painel "Plano" mostra a duração, o volume previsto e,
   se o pico passar do rate limit do APIM, o valor de `calls` que precisa ser configurado.
3. **Execução**: acompanhamento ao vivo (2xx/s, erros/s, p95/s, códigos HTTP), com botão para parar.
4. **Histórico**: todos os testes ficam salvos em `data/tests/` (resumo em JSON e CSV com cada requisição).
   "Ver" abre o relatório, "Exportar HTML" gera um arquivo único para apresentar (abre offline), "CSV" baixa os dados brutos.
5. **Aviso de rate limit**: ao escolher a modalidade, o painel "Plano" informa se o pico passa do rate limit do APIM
   levantado na análise inicial e qual valor de `calls` pedir. É só informativo: a aplicação não altera nem consulta o APIM.
6. **Fontes**: fontes de dados das APIs (planilha ou CSV, aba, colunas, campos tratados e filtros) e quais APIs estão aptas a
   cada uma. Veja "Fontes de dados" abaixo.
7. **Roteiro**: executa vários testes em sequência sem intervenção (padrão: smoke, escada de cada API, carga combinada e spike),
   com pausa entre os passos. O passo de verificação (smoke) interrompe o roteiro se reprovar. A carga combinada com TPS `auto`
   usa o menor TPS máximo sustentado encontrado nas escadas. Usa as credenciais e critérios preenchidos em Novo teste.
   Ao terminar, "Ver relatório do roteiro" abre o **relatório consolidado**: resumo executivo por API com todas as modalidades,
   tabela dos passos, o relatório completo de cada passo (expansível) e, no final, a **comparação entre modalidades**:
   capacidade confiável por API (o menor resultado entre escada, combinada e spike), tabela smoke x escada x combinada x spike
   (p50/p95/p99, erro, p95 em relação ao smoke), gráfico de p95 por carga em cada modalidade e os ganhos e perdas entre elas
   (degradação desde a carga mínima, interferência entre APIs na carga combinada, custo da subida brusca e recuperação do spike).
   Os roteiros ficam em `data/scripts/` e aparecem no topo do Histórico, com exportação em HTML.
   No editor, o **escopo** (no topo) escolhe os domínios, pastas e APIs do roteiro, na mesma árvore do Novo teste. Cada
   passo mostra só um resumo ("Todas do escopo (5)"); clicando nele dá para escolher APIs específicas. A **escada por API**
   é uma linha só e vira uma escada para cada API ao iniciar. Os passos podem ser adicionados, duplicados, removidos e
   reordenados (até 100 execuções por roteiro).
8. **Comparação**: no Histórico, marque de 2 a 6 testes e clique em "Comparar selecionados". O mais antigo é a referência (A);
   para cada API há uma tabela com todos os testes (capacidade sustentada e variação contra A, p95, sucesso, saturação, veredito),
   o percentual de cada tipo de erro por teste e os gráficos de p95 e vazão por patamar de TPS, com uma linha por teste.
   APIs que não existem em algum teste aparecem como "não testada". A comparação também é exportada em HTML.
   No mesmo painel, **Excluir selecionados** apaga vários testes de uma vez (JSON e CSV); "Selecionar mais antigos que 30 dias"
   ajuda na limpeza.

### APIs (cadastro estilo Postman)

Na aba **APIs** cada API é cadastrada como no Postman: método, URL, Params, Headers, Body (nenhum, raw JSON, raw texto
ou x-www-form-urlencoded) e Variáveis. Na primeira execução as 3 APIs originais são criadas nesse formato em `data/apis.json`
(geram exatamente as mesmas requisições de antes). Os parâmetros do agendamento (startDateTime, category...) passaram a ser
variáveis da própria API.

**Domínios**: um domínio agrupa várias APIs (como uma collection do Postman), com URL base,
variáveis e headers comuns (o que estiver na API tem prioridade). Uma API também pode ficar avulsa. Na aba APIs a lista
é uma árvore (domínio > APIs). Em Novo teste, marcar o domínio marca todas as APIs dele, e a URL base de cada
domínio pode ser trocada só para aquele teste. Num perfil de credencial, marcar o domínio inteiro faz o perfil valer
também para as APIs criadas depois nele. Excluir um domínio mantém as APIs, como avulsas.

Dentro do domínio dá para criar **pastas e subpastas** em qualquer nível, como no Postman (ex.: APIM > TMF673 - Geographic
Address > GET, POST, PATCH...). Na árvore, os botões **+** (nova pasta ou nova API) e **...** (renomear, excluir, editar o
domínio) aparecem ao passar o mouse, e APIs e pastas podem ser arrastadas para mover. Excluir uma pasta sobe o conteúdo
dela para a pasta de cima (nada é apagado). Em Novo teste, marcar uma pasta marca todas as APIs dentro dela, em qualquer nível. As 3 APIs originais ficam no
domínio "APIs TMF (APIM)" (`data/apps.json`).

Variáveis `{{nome}}` podem ser usadas na URL, params, headers, body e nas variáveis da API:

- `{{baseUrl}}`: URL base do domínio (ou a URL base geral de Novo teste, para API avulsa). URL começando com `/` também usa a URL base.
- Campos tratados da fonte de dados: `{{streetNr}}`, `{{postcode}}`, `{{externalId}}`, `{{endereco}}`, `{{cidade}}`, `{{uf}}`, `{{line}}`.
- Qualquer coluna marcada na fonte de dados da API, pelo nome da variável (o da coluna, se não foi renomeada), ex.:
  `{{Sistema externo}}`, `{{Complemento}}`. Veja "Fontes de dados" abaixo.
- Dinâmicas, geradas a cada requisição: `{{$guid}}`, `{{$timestamp}}`, `{{$isoTimestamp}}`, `{{$randomInt}}`, `{{$data}}`, `{{$data+N}}`, `{{$data-N}}`.
- Variáveis da própria API (aba Variáveis), que podem usar as anteriores, ex.: `startDateTime = {{$data+1}}T08:00:00`.

Na URL e nos params os valores são codificados; no body JSON, escapados. Cada requisição sorteia um registro da fonte de dados
da API entre os que têm preenchidos todos os campos usados pela API; uma API que não usa dados não precisa de fonte. Variável inexistente impede
o teste de começar, com a mensagem indicando qual.

Outros recursos da aba: **Enviar** (uma requisição real de conferência com um registro sorteado ou a linha escolhida, mostrando
a requisição enviada e a resposta; segredos aparecem como `***`), **Importar cURL** (no Postman: Code > cURL; headers de
credencial são descartados e devem ir para um perfil da aba Credenciais), SLA p95 padrão, cor nos gráficos e rate limit do APIM
(usado no aviso do painel Plano). Cada teste grava uma cópia da definição das APIs usadas.

**Validação da resposta** (aba Validação da API): regras conferidas em cada resposta 2xx durante o teste. Se alguma falha, a
resposta conta como **2xx inválida**, que é erro (entra na taxa de erro e não conta na vazão 2xx). Regras disponíveis: corpo
contém / não contém um texto, campo JSON existe, campo JSON não vazio (nem nulo, `""`, `[]` ou `{}`), campo JSON igual a um
valor (comparado como texto), lista JSON tem item com (condições `campo=valor` separadas por `;`, sem diferenciar maiúsculas e
acentos) e tempo de resposta máximo em ms. Caminho JSON no formato `$.campo.lista[0].id` (`$` sozinho é a raiz); `[*]` pega todos
os itens de uma lista e a regra passa se algum atender. O valor das regras aceita `{{variáveis}}` da massa e da API, resolvidas com o
mesmo registro usado na requisição, e uma API só sorteia registros com essas colunas preenchidas. Exemplo para conferir o
complemento da planilha: regra **Lista JSON tem item com**, caminho `$[*].geographicAddressComplement`, valor
`name={{Complemento}}; value={{Complemento Valor}}`. Respostas fora de 2xx não passam pela validação: seguem o status HTTP e as respostas funcionais. O relatório mostra as
regras usadas, quantas respostas falharam em cada uma e amostras com o motivo (ex.: `$.status = "OK" (veio "ERRO")`). O botão
Enviar mostra o resultado de cada regra; nele, a linha da massa pode ser `15` ou `Aba:15`. Regras que leem o corpo fazem o gerador ler a resposta inteira (até 2 MB), o que
custa um pouco mais de CPU; em cargas altas, acompanhe o atraso do gerador no relatório.

### API Gateway do domínio

Cada domínio (aba APIs, clique no nome do domínio) informa o **API Gateway** por onde as APIs dele passam: tipo, nome/instância,
origem e data da análise e observações (uma por linha). O rate limit de cada operação continua na API (aba Configurações) e é usado
só nos avisos de Novo teste e Roteiro. O relatório mostra "Observações do API Gateway no momento do teste" com o nome/instância, a
origem e as observações do gateway das APIs testadas (um bloco por gateway, quando houver mais de um), sem tabela de limites; os
textos da análise usam o nome genérico "API Gateway" (ex.: "rate limit do API Gateway (429)"). Na primeira execução o domínio
original recebe as observações que estavam em `data/apim-limits.json`.

### Fontes de dados

Cada API tira os valores das `{{variáveis}}` de uma **fonte de dados**, cadastrada na aba **Fontes**:

- **Arquivo**: planilha `.xlsx` ou `.csv` da pasta `fonte/` (botão Enviar arquivo copia um arquivo para lá). CSV com `;`, `,` ou
  tab, em UTF-8 ou no padrão do Excel em português (Windows-1252).
- **Aba**: uma aba específica ou todas juntas (as colunas de todas viram variáveis; a que falta numa aba fica vazia).
  **Linha do cabeçalho**: se a planilha tiver títulos acima dos nomes das colunas.
- **Colunas**: marque as que viram variáveis e, se quiser, dê outro nome (ex.: `Complemento Valor` vira `{{complementoValor}}`).
- **Campos tratados**: qual coluna alimenta `{{streetNr}}` (coluna de número, usada como está, "SN" = sem número é válido;
  vazio = último termo do Endereço com dígito; uma coluna "Numero endereço" é reconhecida sozinha), `{{postcode}}` (8 dígitos),
  `{{externalId}}` (só dígitos), `{{endereco}}`, `{{cidade}}` e `{{uf}}`.
- **Filtros**: só as linhas que atendem a todos entram na fonte (preenchida, vazia, igual a, diferente de, contém; sem diferenciar
  maiúsculas e acentos).

A fonte de uma API é a escolhida na aba Configurações da API; sem escolha, vale a fonte padrão do domínio e, por último, a
fonte padrão geral (marcada com "Tornar padrão"; ao excluir a padrão, a próxima da lista assume). Na primeira execução é criada a fonte **Massa padrão** (veja `MASSA_FILE` em "Como rodar"), que só passa a ter registros depois do envio da planilha.
Na tela da fonte, **APIs aptas** lista cada API com as variáveis que ela usa, se todas existem na fonte e quantos registros são
sorteáveis (linhas com todas elas preenchidas); os botões ligam a fonte à API ou ao domínio. O cadastro fica em
`data/sources.json` (só a configuração); os registros ficam em memória e são relidos ao salvar, ao enviar o arquivo de novo ou em
Recarregar arquivo. O relatório do teste mostra a fonte usada por cada API.

### Credenciais (perfis de autenticação)

Cada API pode ter a sua própria autenticação. Na aba **Credenciais** você cadastra perfis e marca quais APIs cada um suporta;
em **Novo teste**, no painel 1, você marca na lista quais credenciais vai usar: só as APIs cobertas por elas ficam liberadas
para marcar (e para editar SLA e regras). O Roteiro usa as mesmas credenciais escolhidas. Se uma API for coberta por duas
credenciais escolhidas, o painel pede qual usar.

Tipos suportados:

| Tipo | Salvo no perfil | Pedido na hora (nunca salvo) |
|---|---|---|
| OAuth2 client credentials | token URL, client ID, scope, audience, envio do secret (corpo ou Basic) | client secret |
| OAuth2 password (ROPC) | token URL, client ID, scope, audience, usuário | senha (e client secret, se o client exigir) |
| OAuth2 com certificado (private_key_jwt) | token URL, client ID, scope, audience | certificado e chave privada PEM |
| Basic | usuário | senha |
| API Key | header ou query, nome (ex.: `Ocp-Apim-Subscription-Key`) | valor da chave |
| Bearer fixo | - | token |
| Sem autenticação | - | - |

Qualquer perfil pode usar também **mTLS** (certificado de cliente nas chamadas às APIs, pedido na hora) e **headers extras**
(valor fixo salvo, ou marcado como secreto para ser pedido na hora).

Regras de segurança:

- Os perfis ficam em `data/auth-profiles.json` **sem nenhum segredo**.
- Os segredos ficam só na memória da página (somem ao recarregar ou fechar) e, no servidor, só enquanto o teste ou roteiro roda;
  ao terminar são descartados. Não vão para o histórico, CSV, relatório nem roteiro salvo.
- O relatório registra apenas o perfil, o tipo e a identificação (appid/azp do token, client ID, usuário ou nome do header) de cada API.
- Tokens OAuth2 são renovados automaticamente 5 minutos antes de expirar, por perfil.

### Modo de ensaio (mock local)

Em **Novo teste**, marque "Modo de ensaio". O teste avulso e o roteiro passam a rodar contra um mock local das 3 APIs,
sem pedir token a nenhum provedor e sem chamar o APIM (credenciais não são necessárias). Serve para ensaiar o procedimento,
ver a Execução, os alertas e o relatório antes da janela. O mock é configurável: latência base (agendamento 3x),
capacidade por API (acima dela a latência cresce e surgem 5xx), 5xx base, rate limit por minuto (429), 412 EC008 no
agendamento, retry do APIM (+3s) e endereços de Manaus (CEP 69...) mais lentos. Na aba Roteiro há um botão para usar
durações curtas (~6 min). Os resultados ficam marcados como ENSAIO no histórico e no relatório. A opção não fica salva:
ao recarregar a página, o app volta ao modo real.

### Proteções durante a execução

- A máquina não entra em suspensão enquanto houver teste ou roteiro rodando (Windows/WSL: Python do Windows via ctypes, com PowerShell de reserva; Linux: `systemd-inhibit`; macOS: `caffeinate`).
  Dentro do Docker não há como segurar a suspensão do host.
- Alertas em destaque, com aviso sonoro e notificação do navegador: falha ao renovar o token, nenhuma resposta em 10s,
  30% ou mais de erros de conexão/timeout (VPN, rede ou WAF) e 30% ou mais de respostas 401/403.

## O que o relatório mostra

- **Resumo executivo** em linguagem de negócio: capacidade sustentada por API, folga ou déficit em relação à meta, ponto de saturação,
  ruptura, gargalo provável e recomendações.
- **Ponto de saturação**: estágio em que o p95 passa de 2x a referência e continua alto, antes de qualquer erro.
- **Concorrência necessária** (lei de Little = TPS x latência média): quantas requisições simultâneas o backend precisa suportar na meta.
- **Retries escondidos do APIM**: concentração de respostas em ~3s/6s/9s acima da latência normal (policy de retry com intervalo de 3s).
- **Dois perfis de resposta e cauda longa**: p95 muito acima do p50 e máximos muito acima do p99.
- **Códigos de negócio** extraídos do corpo da resposta (ex.: 412 EC008), além do status HTTP.
- **Gráficos**: curvas de capacidade por API (latência p50/p95/p99 x carga com SLA, vazão entregue x ideal, com marcos de saturação,
  ruptura e meta), linha do tempo por API (alvo, sucesso e erros por segundo, com marcos do primeiro 429/5xx/timeout e da parada)
  e mapa de calor de latência ao longo do tempo.
- Testes antigos são reanalisados ao abrir, ganhando os novos achados. O mapa de calor só existe para testes feitos a partir desta versão.

## Ranking de consultas lentas

Cada teste registra a latência e o tamanho da resposta de cada endereço/externalId. O relatório traz, por API, as
consultas mais lentas: primeiro as "sempre lentas" (até a chamada mais rápida ficou acima do p95 da API, o que indica problema
no dado ou na consulta, e não na carga) e depois as demais por mediana. Também mostra a correlação entre o tamanho da resposta e a latência.
O botão "Baixar CSV para o Inventário" gera um CSV (separador `;`, abre direto no Excel) com endereço, CEP, número, externalId,
latências, tamanho e a requisição pronta para reproduzir. O botão funciona também no HTML exportado.

## Tema claro/escuro

O botão "Tema" na barra superior alterna entre claro (padrão) e escuro, e a escolha fica salva no navegador.
O HTML exportado também tem esse botão. As cores dos gráficos têm uma versão própria para o modo escuro, validada para daltonismo e contraste.

## Modalidades

| Modalidade | Estágios | Para que serve |
|---|---|---|
| Smoke | 1 TPS por 30s | Validar token, massa e conectividade. Rode antes de tudo. |
| Carga constante | TPS fixo pelo tempo definido | Confirmar um patamar, por exemplo 500 TPS por 5 min |
| Escada / Stress | 10, 20 ... 100, 200 ... até o máximo (500 ou mais) | Encontrar a capacidade máxima sustentada e o ponto de ruptura |
| Pico (spike) | base, salto para o pico sem rampa, recuperação | Simular a rajada de mídia, sem contar com o auto scaling |

O TPS vale **por API**. Com 3 APIs a 100 TPS, o total é de 300 req/s.

## Como a carga é gerada

- **Modelo aberto** (taxa de chegada constante): as requisições saem no ritmo do TPS alvo, sem esperar as
  respostas anteriores, como acontece com usuários reais. Se o serviço ficar lento, as requisições em voo se acumulam
  até o teto configurado; o que passar desse teto aparece como "não disparada" no relatório.
- **Massa aleatória**: cada requisição sorteia um registro (com reposição) da fonte de dados da API, separadamente para cada API.
  Só entram no sorteio os registros com todos os campos usados pela API preenchidos. Os campos tratados seguem a configuração
  da fonte (ex.: CEP completado com zeros até 8 dígitos, externalId só com os dígitos de "Sistema externo").
- **Várias threads de disparo**: o TLS do HTTPS consome cerca de 1 núcleo a cada ~1.000 req/s. O motor divide o TPS
  entre threads (~250 req/s por thread, até o número de núcleos menos 2) e agrega os resultados no processo principal.
  Com uma única thread, 1.500 req/s HTTPS atrasavam o gerador em 4,7s; com 6 threads, o atraso fica em ~11 ms.
- O token é renovado em segundo plano antes de expirar. O secret fica só na memória (no roteiro, é descartado ao final).

## Critérios de aprovação por estágio (configuráveis)

- Erro (qualquer resposta que não seja 2xx, 2xx reprovada na validação da API, timeout, erro de rede ou requisição não disparada) <= 1%
- Latência p95 <= SLA definido **por API** (sugestão a partir do Smoke de 14/12: endereço 2000 ms, viabilidade 3000 ms, agendamento 7000 ms; os valores ficam salvos no navegador)
- Vazão de respostas 2xx >= 95% do TPS alvo

A **capacidade máxima sustentada** é o maior estágio aprovado antes da primeira reprovação.
Como proteção para produção, o teste é abortado se a taxa de erro dos últimos 10s chegar a 50% (configurável; 0 desativa).
O timeout do cliente por requisição é configurável (padrão 30.000 ms).

### Respostas funcionais

Em Novo teste (painel 4, "Respostas funcionais") ficam as regras de respostas que representam regra de negócio e **não contam
como erro**: cada regra tem API (ou `*` para todas), status HTTP, um texto que o corpo deve conter e uma descrição. A regra padrão
é 412 com `EC008` (sem slots para o período). As regras ficam em `data/functional-rules.json`, valem a partir do próximo teste
e podem ser restauradas ao padrão. Há também a opção de contar qualquer HTTP 404 como resposta funcional (endereço ou ID não encontrado).

### Classificação das respostas

| Classe | Conta como |
|---|---|
| 2xx com dados | sucesso |
| 2xx vazio | sucesso (o relatório alerta se passar de 10% dos sucessos: possível massa inválida) |
| Resposta funcional (regra de negócio) | sucesso |
| 2xx inválida (reprovada na validação da API) | erro |
| 4xx (exceto 429) | erro |
| 429 rate limit | erro |
| 5xx servidor | erro |
| Timeout | erro |
| Erro de rede | erro |
| Não disparada (gerador saturado) | erro |

## Licença

Distribuído sob a licença MIT. Veja [LICENSE](LICENSE).
