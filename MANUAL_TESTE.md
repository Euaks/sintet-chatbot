# Manual de instalação e teste — Central SINTET

Este manual cobre a instalação, configuração, inicialização e verificação do chatbot e do painel web. Faça os testes com um número de WhatsApp e grupos de teste; evite gerar tickets fictícios em grupos de atendimento reais.

## 1. Pré-requisitos

- Node.js LTS compatível com `whatsapp-web.js` e npm.
- Acesso a uma conta WhatsApp que possa ser vinculada ao bot.
- Chromium ou Google Chrome disponível para o Puppeteer.
- Uma conexão de internet durante a instalação e a inicialização do WhatsApp Web.

O painel escuta somente em `127.0.0.1`; ele deve ser aberto no mesmo computador que executa o processo Node. Não o exponha à rede: a identificação pelo nome no painel não é autenticação.

## 2. Instalar dependências

Abra PowerShell na pasta do projeto:

```powershell
Set-Location "C:\caminho\para\sintet-chatbot"
node --version
npm --version
npm install
```

O repositório não contém `package-lock.json`; por isso, use `npm install` em vez de `npm ci`. Não é necessário executar `instalador_bot.bat`: ele instala ferramentas globalmente e não configura o navegador do Puppeteer.

## 3. Configurar `.env`

Crie o arquivo `.env` na raiz do projeto e preencha os JIDs reais dos grupos. O valor precisa ser o identificador do grupo terminado em `@g.us`, não o nome visível nem o link de convite.

```dotenv
GRUPO_FILIACAO=
GRUPO_CADASTRO=
GRUPO_CARTEIRINHA=
GRUPO_CLUBE=
GRUPO_HOSPEDAGEM=
GRUPO_JURIDICO=
GRUPO_PALMAS=
GRUPO_FINANCEIRO=
GRUPO_COMUNICACAO=
GRUPO_GERAL=
PAINEL_PORTA=3000
```

Se necessário, informe também o executável do navegador:

```dotenv
PUPPETEER_EXECUTABLE_PATH="C:/Program Files/Google/Chrome/Application/chrome.exe"
```

No Linux, o padrão do projeto é `/usr/bin/chromium-browser`; use `PUPPETEER_EXECUTABLE_PATH` se o Chromium estiver em outro local. No Windows, configure o caminho real do Chrome ou Chromium. O bot valida o formato dos JIDs no início e informa as variáveis ausentes ou inválidas.

Para descobrir o JID de um grupo, consulte localmente o `id._serialized` do chat no `whatsapp-web.js` (`client.getChats()` e `chat.isGroup`). Se adicionar temporariamente código de diagnóstico a `chatbot.js`, remova-o após copiar os JIDs. Não compartilhe o `.env`, o QR Code ou a pasta `.wwebjs_auth/`.

Setores sem grupo próprio usam o grupo Geral quando ele está configurado. Se o grupo Geral também estiver ausente ou inválido, a criação do ticket é recusada e o trabalhador recebe um aviso; nenhum destino vazio é usado.

## 4. Iniciar o chatbot e o painel

Na raiz do projeto:

```powershell
npm start
```

Na primeira execução, aguarde o QR Code no terminal e vincule a conta em **WhatsApp → Dispositivos conectados**. Depois, aguarde as mensagens de inicialização e abra `http://127.0.0.1:3000` (ou a porta definida em `PAINEL_PORTA`).

Mantenha esse terminal aberto enquanto estiver usando o painel. Para encerrar, pressione `Ctrl+C`. A sessão do WhatsApp fica em `.wwebjs_auth/`; não apague essa pasta para o uso normal. `executar_bot.bat` também inicia `node chatbot.js`, mas `npm start` deixa explícito que o processo usa a configuração local do projeto.

## 5. Executar os testes automatizados

Os testes não iniciam o WhatsApp nem enviam mensagens reais:

```powershell
npm test
```

Verifique também a sintaxe dos arquivos JavaScript:

```powershell
node --check chatbot.js
node --check atendimento-web.js
node --check ticket-workflow.js
node --check public/app.js
node --check test/atendimento-web.test.js
node --check test/ticket-workflow.test.js
```

Os testes cobrem autorização por setor e participante em `/r`, seleção de `/meustickets`, resumo pelo histórico associado ao protocolo, migração do histórico legado e falhas simuladas de notificação e persistência durante a criação do ticket.

## 6. Roteiro de teste manual

Use um número de trabalhador de teste e um ticket por cenário.

### A. Criar e conferir o histórico

1. Com o bot iniciado, envie uma mensagem ao WhatsApp conectado ao bot e escolha uma opção do menu que encaminhe para atendimento humano.
2. Confirme que o grupo do setor recebe a notificação com o protocolo.
3. Abra o painel, informe o nome do atendente e localize o ticket por nome, telefone ou protocolo.
4. Confira a ordem e a origem das mensagens anteriores do trabalhador e do chatbot.
5. Se o setor escolhido não tiver grupo configurado, confirme o fallback para Geral. Se Geral também não estiver configurado, confirme que o bot avisa o trabalhador e não cria um ticket ativo.

### B. Comandos no WhatsApp

No grupo correspondente ao setor:

1. `/tickets` — confere a fila do setor.
2. `/assumir 123456` — substitua pelo protocolo recebido. O atendente deve receber o resumo da conversa.
3. `/meustickets` — deve listar os tickets assumidos pelo mesmo participante do WhatsApp.
4. `/r 123456 Mensagem de teste` — deve responder ao trabalhador e registrar a mensagem.
5. `/encerrar 123456` — deve encerrar o ticket pelo atendente responsável.

Para testar as recusas, tente `/r` para o mesmo protocolo em outro grupo e, separadamente, com outro participante no grupo correto. Ambos devem ser recusados. Faça esses testes apenas em grupos de teste.

### C. Operações no painel

1. Em um ticket aberto, clique em **Assumir atendimento** e envie uma mensagem pelo painel.
2. Confirme que outro nome não pode responder, transferir ou encerrar esse ticket.
3. Transfira para um setor configurado. O ticket deve voltar à fila, perder a atribuição anterior e manter protocolo e histórico. O grupo de destino deve receber a notificação e conseguir assumir pelo WhatsApp.
4. Assuma um ticket no painel e encerre-o; confira que aparece como finalizado. Reabra-o e confirme que o histórico permanece.
5. Atualize a página ou reinicie o processo e confirme que os registros continuam disponíveis.

O nome informado no painel é uma identificação local, não uma autenticação. Um ticket assumido no painel recebe uma identidade `web:` e não deve ser usado para validar os comandos atribuídos a um JID real do WhatsApp; teste esses dois canais em tickets separados.

### D. Falhas e persistência

- As falhas de envio e gravação são simuladas pelos testes automatizados. Não use JIDs inventados em grupos reais para provocar falhas.
- Após uma falha de notificação na criação, não deve existir novo ticket nem modo humano ativo; a conversa anterior deve continuar sem associação parcial ao novo protocolo.
- Os arquivos de runtime ficam em `data/` e são ignorados pelo Git. Tickets em andamento são preservados; registros encerrados seguem a retenção configurada.

## 7. Diagnóstico rápido

- **Grupo ausente/inválido no terminal:** corrija a variável `GRUPO_*`; use um JID real terminado em `@g.us`.
- **Erro ao iniciar o navegador:** confira `PUPPETEER_EXECUTABLE_PATH` e se o arquivo existe. No Windows, use o caminho real do Chrome/Chromium.
- **Porta ocupada:** altere `PAINEL_PORTA` no `.env` e abra a porta correspondente em `127.0.0.1`.
- **QR Code solicitado novamente:** verifique se `.wwebjs_auth/` foi preservada e se a conta ainda está vinculada.
- **Painel indisponível após fechar o terminal:** reinicie o bot com `npm start`.

O teste manual com uma sessão WhatsApp real continua necessário para confirmar o comportamento dos JIDs, permissões da conta e entrega de mensagens nos grupos configurados.
