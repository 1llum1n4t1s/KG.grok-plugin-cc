[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português (Brasil)](README.pt-BR.md)

# Plugin Grok para Claude Code e Codex

Execute o Grok Build a partir do Claude Code ou do Codex para revisões de código, auditorias de repositório, buscas no X, tarefas delegadas e geração de imagens. Este projeto é um fork de [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc); consulte [NOTICE](NOTICE).

## Requisitos e instalação

Instale o [Grok Build](https://x.ai/cli) (ele precisa oferecer suporte a `grok agent stdio`; execute `grok update` se necessário), faça login ou configure sua chave de API e instale o Git 2.45 ou posterior (ou uma build do Git com `--no-lazy-fetch` retroportado). No Windows, macOS e Linux, instale o Bun 1.5.0 ou posterior; o Node.js não é usado. O uso do Grok é cobrado na conta ou na chave de API utilizada. Os helpers do Windows já vêm incluídos; não é necessário Rust nem MSVC. No Windows, `git.exe` precisa estar no PATH; ambientes que só oferecem `git.cmd` não são compatíveis.

No Claude Code:

```text
/plugin marketplace add 1llum1n4t1s/KG.grok-plugin-cc
/plugin install grok@kagayoi-grok
```

Para o Codex:

```bash
codex plugin marketplace add 1llum1n4t1s/KG.grok-plugin-cc
codex plugin add grok@kagayoi-grok
```

Inicie uma nova tarefa do Codex para carregar suas skills. Instale separadamente em cada host.

### Atualizações

Ative a atualização automática em `/plugin` > **Marketplaces** > `kagayoi-grok` (desativada por padrão) ou execute `claude plugin update grok@kagayoi-grok` e depois `/reload-plugins`. Para o Codex, execute `codex plugin marketplace upgrade kagayoi-grok` e inicie uma nova tarefa.

## Comandos

O Claude Code expõe `/grok:review`, `/grok:adversarial-review`, `/grok:audit`, `/grok:imagine`, `/grok:video`, `/grok:rescue`, `/grok:status`, `/grok:result`, `/grok:cancel`, `/grok:transfer`, `/grok:x` e `/grok:setup`. No Codex, selecione a skill `grok:source-command-<name>` correspondente. Revisão, auditoria e busca no X são somente leitura; rescue pode solicitar edições. Execute `/grok:setup` quando a instalação ou a autenticação falhar. `/grok:setup` também lista os modelos disponíveis, o modelo padrão e o uso restante do plano quando o Grok consegue informá-lo.

- `/grok:review --scope working-tree` revisa as alterações não commitadas. No Windows, `auto` e `working-tree` exigem um snapshot seguro completo e falham sem ele. No macOS/Linux, arquivos que não podem ser lidos com segurança, como arquivos do Git LFS modificados, ficam de fora e são listados no resultado. Use `--scope branch` ou `--base <ref>` para alterações commitadas. No Windows, um repositório com arquivos atribuídos ao Git LFS (rastreados ou não) não pode usar `working-tree`, nem `auto` com alterações não commitadas; use nele `--scope branch` ou `--base <ref>`.
- `/grok:audit authentication` direciona o foco de uma auditoria de todo o repositório. `/grok:rescue <task>` delega uma tarefa. Revisão, revisão adversarial e auditoria aceitam `--language <BCP 47 tag>` e `--effort <low|medium|high>`.
- `/grok:imagine <description>` copia a imagem gerada para `grok-imagine/` no workspace, ou para `--output <path>` dentro dele. Com `grok login`, usa o pool de uso semanal compartilhado da assinatura. Quando `XAI_API_KEY` está definida, o comando para até que `--allow-api-billing` seja informado: as imagens via API são cobradas às tarifas da xAI (a partir de US$ 0,04/imagem para `grok-imagine-image-2.0`).
- `/grok:video --first-frame <path> <description>` gera um vídeo curto (8 segundos e 720p por padrão) e copia o MP4 para `grok-video/` no workspace, ou para `--output <name>` dentro dele. Ajustes: `--duration <1-15>`, `--resolution <480p|720p>`, `--aspect <1:1|16:9|9:16|4:3|3:4|3:2|2:3>`, `--first-frame`, `--last-frame`; as imagens de quadro são caminhos absolutos dentro do workspace. A cobrança segue `/grok:imagine`, incluindo `--allow-api-billing`. Nunca gera de novo por conta própria; se a configuração Zero Data Retention recusar, altere-a com `/privacy` no grok. É obrigatório pelo menos um de `--first-frame` / `--last-frame`.

O companion aplica uma lista de permissões somente leitura e verifica os caminhos das solicitações de arquivo do ACP; tarefas de escrita solicitadas explicitamente podem modificar o workspace. Ele não é um sandbox do sistema operacional e não garante isolamento de acesso completo, inclusive por meio de symlinks. Revise a saída e as alterações do Grok antes de confiar nelas.

Repositórios que usam git-crypt ou um filtro do Git próprio, ou que mostram sinais de já terem usado (em atributos, histórico, configurações locais do Git, submódulos ou repositórios internos), não são revisados, e não há opção para ignorar isso. Repositórios que usam apenas Git LFS podem ser revisados. Não é possível distinguir um repositório onde não resta nenhum sinal. A revisão ao parar permite que o Claude pare e informa que não foi executada.

### Execução em segundo plano, retomada e transferência

- As execuções ocorrem em primeiro plano e retornam o resultado diretamente. Com `--background`, a revisão, a revisão adversarial, a auditoria e o rescue retornam imediatamente um ID de trabalho. `/grok:status [job-id]` mostra o andamento (`--wait` espera o trabalho terminar), `/grok:result [job-id]` mostra a resposta e `/grok:cancel [job-id]` interrompe o trabalho. As execuções em primeiro plano também aparecem na lista.
- `/grok:rescue --resume [job-id] <task>` continua uma tarefa anterior do rescue no mesmo repositório, na sessão do Grok em que ela foi feita, e `--fresh` inicia uma nova. A permissão para editar não é herdada da execução anterior.
- `/grok:transfer [--source <claude-jsonl>]` (somente no Claude Code) passa a conversa atual do Claude para uma nova sessão do Grok e mostra o comando `grok --resume <session-id>` para continuá-la. O que você e o Claude escreveram é enviado à xAI; entradas e saídas de ferramentas, raciocínio e mensagens de subagentes ficam de fora. Só podem ser usadas transcrições dentro de `~/.claude/projects`. Coloque entre aspas simples os caminhos que contêm espaços.
- `/grok:setup --enable-review-gate` (somente no Claude Code) faz o Grok revisar o último turno sempre que o Claude para neste repositório. Se o Grok encontrar um problema, o Claude continua uma vez para corrigi-lo. Vem desativado por padrão, e cada revisão consome cota do Grok. Desative com `--disable-review-gate`.
- Os registros dos trabalhos ficam fora do repositório, no diretório de dados do plugin, até 50 por repositório. Eles contêm a resposta e os primeiros 96 caracteres da solicitação. Quando uma sessão do Claude Code termina, seus trabalhos em andamento são interrompidos e seus registros são excluídos.

## Servidor MCP

Clientes MCP que não conseguem carregar plugins e gateways como o Toolport podem usar o servidor stdio incluído. Clone-o com `git clone https://github.com/1llum1n4t1s/KG.grok-plugin-cc` e substitua `<plugin-root>` pelo caminho absoluto de `plugins/grok` no clone; atualize com `git pull`. Não aponte para o cache de plugins do host, cujo caminho muda a cada versão.

```json
{
  "command": "bun",
  "args": ["--config=<plugin-root>/config/bunfig.toml", "--no-env-file", "<plugin-root>/scripts/grok-mcp.mjs"]
}
```

Ele oferece `review`, `adversarial_review`, `audit`, `x_search`, `rescue`, `imagine`, `video` e `setup`. `cwd` deve ser um caminho absoluto. `rescue` só edita arquivos com `write: true`; `imagine` e `video` salvam arquivos dentro de `cwd`; as demais são somente leitura. No Claude Code e no Codex, o plugin já é suficiente.

Defina o tempo limite das solicitações do cliente em pelo menos 600 segundos. O servidor interrompe a execução após 590 segundos; altere isso com `GROK_MCP_TIMEOUT_SECONDS`, mantendo o valor pelo menos 10 segundos abaixo do limite do cliente, para que o resultado de uma execução interrompida ainda possa chegar.

## Idioma de exibição

As mensagens do companion seguem `GROK_PLUGIN_LANGUAGE`, depois `LC_ALL`, `LC_MESSAGES`, `LANG`, o idioma do sistema e, por fim, o inglês (`ja`, `en`, `zh-CN`, `zh-TW`, `ko`, `es`, `fr`, `de`, `pt-BR`). `--language` é separado: define o idioma do texto de revisão do Grok.

## Solução de problemas

- HTTP 402 com `usage balance exhausted`: o saldo de uso do Grok Build (compartilhado com a geração de imagens da assinatura) se esgotou; tente novamente após a recuperação.
- Se as ferramentas de imagem exigirem uma assinatura SuperGrok, use um plano que inclua o Imagine ou uma chave de API com `--allow-api-billing`.
- Um timeout, uma negação de permissão, uma revisão incompleta ou uma parada do agente não confirmada são uma invocação com falha; não trate a saída parcial como completa.
- Imagens de referência: `--image <path>` (repetível) passa um arquivo PNG, JPEG ou WebP para editar ou usar como referência. O arquivo pode estar fora do repositório e não é alterado. A edição de uma única imagem mantém a proporção dela.
- Modelos de imagem: `--image-model <id>` (`GROK_PLUGIN_IMAGE_MODEL`) e, para edições, `--image-edit-model <id>` (`GROK_PLUGIN_IMAGE_EDIT_MODEL`). O padrão é `grok-imagine-image-2.0`, a menos que você mesmo defina `GROK_IMAGE_GEN_MODEL_OVERRIDE` / `GROK_IMAGE_EDIT_MODEL_OVERRIDE`. Informe `auto` para deixar o Grok escolher. `--effort` define a profundidade de raciocínio do chat, não a qualidade da imagem.
- Em revisões e tarefas somente leitura, Python, Node.js, Bun e wrappers de shell são negados; use as ferramentas de arquivo integradas para inspecionar as evidências.

Para builds a partir do código-fonte e validação, consulte [Desenvolvimento](CONTRIBUTING.md#english). A estrutura do runtime está descrita em [DESIGN.md](DESIGN.md).
