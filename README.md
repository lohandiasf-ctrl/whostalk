# Whostalk

Overlay para o OBS que mostra quem está falando na sua chamada de voz do Discord: uma lista vertical compacta, com avatar pequeno e nome ao lado. Quem fala acende; quem está em silêncio fica escurecido.

Feito por [lohandiasf-ctrl](https://github.com/lohandiasf-ctrl).

![Painel do Whostalk, com a prévia do overlay](docs/painel.png)

## Baixar

1. Baixe o instalador em [Releases](https://github.com/lohandiasf-ctrl/whostalk/releases/latest) e abra.
2. O Windows pode avisar que o programa é desconhecido, porque ele não tem assinatura digital paga. Nesse caso, clique em **Mais informações** e em **Executar assim mesmo**.
3. O painel abre no navegador com um tutorial.

Precisa do Windows 10 ou 11, do Discord para computador e do OBS 28 ou mais novo, todos no mesmo PC.

Cada pessoa cria o próprio aplicativo no site do Discord, uma única vez. O painel mostra o passo a passo, que leva uns 2 minutos.

## O que faz

- Lista compacta com o nome à direita ou à esquerda da imagem, e outros temas prontos.
- O destaque não pisca nas pausas curtas da fala.
- Acompanha a troca de canal e reconecta sozinho.
- Entra sozinho na cena do OBS, uma única vez e nunca durante uma live ou gravação.
- Escala, luz, contorno, brilho em volta, fonte e sete animações.
- Ajustes por pessoa: apelido, imagens e GIFs por estado, cor, animação, esconder e bloquear.
- Backup com imagens, cópias automáticas e teste no OBS sem ninguém falar.
- Client Secret e login do Discord guardados com a criptografia do Windows. Nada passa por servidor nosso.

## Rodar pelo código

Precisa do Windows 10 ou 11, do [Rust](https://rustup.rs/) e das ferramentas de C++ do Visual Studio.

```powershell
cargo run --manifest-path app/Cargo.toml
```

O app fica ao lado do relógio e abre o editor em <http://127.0.0.1:7431/editor/>. O editor abre em português, espanhol ou inglês, conforme o navegador; dá para trocar no botão de aparência, no canto de cima.

### Gerar o instalador

```powershell
cd app
npx --yes @tauri-apps/cli@2 build
```

O instalador sai em `app/target/release/bundle/nsis`. Ele não leva nenhum dado seu.

O botão **Como usar**, no topo do painel, abre um tutorial de sete páginas.

## Conectar ao Discord

O Discord só libera esses dados para um aplicativo seu. O aplicativo de desktop precisa estar aberto neste computador.

A aba **Discord** do painel leva você por estes passos, com botões que abrem cada página. A conexão começa sozinha quando você cola o Client Secret.

1. Em <https://discord.com/developers/applications>, crie um aplicativo na sua conta pessoal.
2. Em **OAuth2**, copie o **Client ID** e o **Client Secret**.
3. Ainda em **OAuth2**, adicione o redirect `http://127.0.0.1` e salve.
4. Na aba **Discord** do editor, cole os dois e conecte.
5. Autorize na janela que aparece no Discord.

O app pede ao Discord só as permissões `rpc` e `rpc.voice.read`: saber em que canal você está, quem está nele e quem está falando. Ele não ouve nem grava áudio, e nenhum bot entra na chamada.

O Client Secret e o login ficam em `secrets.json`, na pasta `%APPDATA%\Whostalk`, criptografados para a sua conta do Windows. O arquivo não funciona em outro computador ou em outra conta.

## Colocar no OBS

Com o Discord conectado e o painel aberto, o overlay entra sozinho na cena aberta no OBS, uma única vez e nunca durante uma live ou gravação. Isso usa o servidor WebSocket do próprio OBS (28 ou mais novo). Se ele estiver desligado, feche o OBS e clique em **Ligar para mim** no painel.

Se preferir, use **Colocar no OBS** no editor, arraste o botão **Arraste para o OBS** para a janela dele ou crie uma fonte **Navegador** com o endereço e o tamanho mostrados lá. Para posicionar sem chamada, acrescente `?demo=1` ao endereço.

Para ver o efeito sem ninguém falar, marque **Mostrar este teste também no OBS**, abaixo da prévia. O overlay volta sozinho à chamada de verdade quando você desliga o teste ou fecha o painel.

## Backup

Na aba **Backup**:

- **Baixar backup** gera um arquivo com pessoas, presets e imagens. O login do Discord nunca vai junto. O arquivo contém IDs do Discord das pessoas da sua lista.
- **Escolher arquivo** junta o backup ao que você tem ou troca tudo. Nada é salvo antes de você clicar em **Salvar alterações**.
- **Cópias automáticas** guarda as últimas 30 versões salvas, sem as imagens.

Se `config.json` tiver algum valor errado, só esse valor volta ao padrão. O arquivo original fica guardado ao lado, como `config.broken-….json`.

## Testes

```powershell
cargo build --manifest-path app/Cargo.toml
cargo test --lib --manifest-path app/Cargo.toml
node --test test/editor.test.js test/model.test.js test/i18n.test.js
node scripts/check-themes.mjs
node scripts/check-motion.mjs
node scripts/check-editor.mjs
node scripts/check-look.mjs
```

Os quatro últimos abrem um navegador em segundo plano. Se o Edge não estiver no local padrão, indique outro Chromium em `KV_EDGE`.

Variáveis: `KV_PORT` (padrão `7431`), `KV_DATA_DIR` e `KV_PUBLIC_DIR` (serve as páginas de uma pasta, para desenvolvimento).

## Licença

[MIT](LICENSE). Partes do código vêm do [Kosmik Voice](https://github.com/kosmik-code/kosmik-voice), também MIT; o aviso dele está no mesmo arquivo.

Este projeto não tem ligação com o Discord nem com o OBS.
