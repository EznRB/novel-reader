# Provedores de voz do NoveLit

## Padrão: Microsoft Edge TTS

O leitor continua usando Microsoft Edge TTS por padrão. Ele não exige uma chave NVIDIA e mantém as vozes portuguesas já atribuídas aos personagens. Os estilos de leitura e os ajustes de velocidade do Edge são aplicados pelo NoveLit.

## Opcional: NVIDIA Magpie Multilingual

1. Crie uma chave de API em [NVIDIA Build](https://build.nvidia.com/nvidia/magpie-tts-multilingual).
2. Salve-a como o segredo `NVIDIA_API_KEY` no Replit, ou no gerenciador de segredos do seu host. Nunca coloque a chave em `.replit`, no código, em um arquivo `.env` versionado ou em logs.
3. No leitor, abra **Configurações → Voz de leitura → NVIDIA Magpie**.
4. Para voltar ao Edge, escolha **Edge** no mesmo controle.

O provedor fica salvo neste navegador; a opção padrão é Edge. Se Magpie for selecionado sem a chave, o leitor mostra uma mensagem de configuração e não troca silenciosamente para outro serviço.

### Compatibilidade e formato

- A integração usa a API HTTP hospedada do modelo **Magpie TTS Multilingual**.
- O modelo oferece suporte oficial a português brasileiro (`pt-BR`) e as vozes `Diego`, `Louise` e `Isabela`.
- As vozes do Edge são associadas às vozes Magpie disponíveis: Antonio/Duarte → Diego; Francisca/Raquel → Louise; Thalita → Isabela.
- O endpoint NVIDIA recebe `multipart/form-data` e devolve WAV. O NoveLit limita cada solicitação a 2.000 caracteres e divide a narração em blocos menores.
- Os controles de velocidade funcionam no player; as alterações de prosódia específicas do Edge não são enviadas ao Magpie.

### Limites, custo e privacidade

A NVIDIA descreve as APIs serverless do Build como gratuitas para prototipagem/desenvolvimento, sujeitas a limites de uso. Não trate esse acesso como serviço gratuito com disponibilidade ou volume garantidos para produção.

Ao usar Magpie, o texto do trecho sai do servidor do NoveLit e é enviado à NVIDIA. Solicitações da API de desenvolvimento podem ser registradas conforme os termos da NVIDIA. Use Magpie apenas para conteúdo que você tem permissão para enviar a um serviço externo; Edge permanece a escolha padrão se isso não for adequado.

### Verificação e referências oficiais

As informações abaixo foram conferidas em **28 de novembro de 2026**:

- [NVIDIA Build — Magpie TTS Multilingual e exemplos HTTP](https://build.nvidia.com/nvidia/magpie-tts-multilingual/api)
- [NVIDIA NIM — parâmetros HTTP de síntese e resposta WAV](https://docs.nvidia.com/nim/speech/latest/reference/api-references/tts/http-tts.html)
- [NVIDIA NIM — idiomas e vozes por modelo](https://docs.nvidia.com/nim/speech/latest/reference/support-matrix/tts.html)
- [NVIDIA Build — disponibilidade e limites das APIs](https://build.nvidia.com/settings/limits)
- [Cliente Python oficial NVIDIA Riva](https://github.com/nvidia-riva/python-clients) — referência para o fluxo gRPC; o NoveLit usa a API HTTP e não depende desse repositório.
