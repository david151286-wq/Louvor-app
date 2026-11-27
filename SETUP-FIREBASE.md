# Ligar a sincronização com acesso só para a equipe

O app já está pronto. Agora ele usa **entrar com Google**: cada pessoa entra com a própria conta, e só os e-mails que a liderança liberar conseguem ver os dados do ministério. Ninguém de fora entra só por ter o link.

São 8 passos, uns 15 minutos, todos no navegador. Faça na ordem.

## 1. Criar o projeto

1. Abra <https://console.firebase.google.com> e entre com a sua conta Google.
2. **Adicionar projeto** → dê um nome (ex.: `pipq-louvor`) → pode desligar o Google Analytics → **Criar projeto**.

## 2. Registrar o app da Web

1. Na página inicial do projeto, clique no ícone **`</>`** (Web).
2. Apelido: `PIPQ Louvor`. **Não** marque Firebase Hosting.
3. O console mostra um bloco `const firebaseConfig = { ... }`. Copie os valores.

## 3. Colar as chaves no app

Abra o arquivo `firebase-config.js` e substitua os valores de exemplo pelos seus:

```js
window.FIREBASE_CONFIG = {
  apiKey: 'AIza...',
  authDomain: 'pipq-louvor.firebaseapp.com',
  projectId: 'pipq-louvor',
  storageBucket: 'pipq-louvor.appspot.com',
  messagingSenderId: '1234567890',
  appId: '1:1234567890:web:abc123'
};
```

Enquanto essas chaves não forem trocadas, o app segue 100% funcional, só que sem sincronizar.

> Essas chaves são públicas de propósito (é assim no Firebase). Quem protege os dados são as regras do passo 7 — não é preciso esconder o arquivo.

## 4. Criar o banco de dados

1. Menu lateral → **Criação / Build** → **Firestore Database** → **Criar banco de dados**.
2. Escolha **Modo de produção** e a localização mais próxima (ex.: `southamerica-east1`).

## 5. Ativar o login com Google

1. Menu lateral → **Criação / Build** → **Authentication** → **Começar**.
2. Aba **Sign-in method** (ou "Método de login").
3. Clique em **Google** → ative a chave → escolha um **e-mail de suporte** (o seu) → **Salvar**.
4. **Não** é preciso ativar o login anônimo; pode deixá-lo desligado.

## 6. Autorizar o endereço do app

O Google só deixa entrar a partir de endereços cadastrados.

1. Ainda em **Authentication** → aba **Settings** (Configurações) → **Authorized domains** (Domínios autorizados).
2. Confira se estão na lista: `localhost` e `seu-projeto.firebaseapp.com` (esses já vêm).
3. **Adicionar domínio** e coloque o endereço onde o app está publicado, sem `https://` e sem barra no fim. Exemplo: `meu-app.freebuff.site`.
   - Se você abre o app por um endereço próprio (tipo `louvor.igreja.com`), adicione esse também.
   - Testando no computador por `http://localhost:3000`, o `localhost` já cobre.

Se esquecer este passo, o app mostra o aviso "autorize o endereço do app em Authentication > Domínios autorizados".

## 7. Publicar as regras de segurança

1. **Firestore Database** → aba **Regras**.
2. Apague o conteúdo, cole o que está em `firestore.rules` e clique em **Publicar**.

Essas regras fazem o essencial: só e-mail que está na lista de acesso lê ou escreve, e só administrador mexe na lista.

## 8. Cadastrar o primeiro administrador (uma vez só)

O app tem uma tela de **primeiro acesso** para isso — não é preciso mexer no console.

1. Abra o app → menu (☰) → **Sincronização** → **Entrar com Google** → escolha a conta que vai administrar o ministério.
2. O painel mostra **Primeiro acesso**, explicando que o app ainda não tem administrador.
3. Toque em **Cadastrar como administrador**. A conta Google usada vira administradora, o app cria as escalas, o repertório e os avisos iniciais na nuvem e libera a seção **Quem pode entrar**.

Essa tela aparece **uma única vez**. Depois que existe um administrador, ninguém mais consegue se cadastrar sozinho: quem entrar vê "ainda não está na lista do ministério" e só o administrador libera.

> **Faça isso logo depois de publicar as regras**, antes de divulgar o endereço do app. Enquanto ninguém se cadastrou, quem abrir o app primeiro com uma conta Google pode virar o administrador.

> **Prefere criar à mão no console?** Dá no mesmo: Firestore → **Iniciar coleção** `ministries` → documento `pipq` → coleção `allowed` → documento com o seu e-mail em minúsculas → campos `email` (string), `name` (string) e `admin` (boolean `true`). Nesse caso, abra o app e entre normalmente; a tela de primeiro acesso não aparece mais porque a conta já está na lista.

> **Precisa refazer o primeiro acesso?** No console, apague o documento `ministries/pipq/meta/setup`. A tela volta a aparecer (lembre-se: a próxima conta Google que se cadastrar vira administradora).

## 9. Primeiro uso

1. Abra o app → menu (☰) → **Sincronização** → **Entrar com Google** → escolha sua conta.
2. O app reconhece que você é administrador, envia as escalas, músicas, avisos e mensagens de exemplo para a nuvem e mostra **Sincronizada**.
3. Ainda no painel, em **Quem pode entrar**, digite o Gmail de cada pessoa da equipe e toque em **Liberar acesso**. É isso que dá entrada a ela — não precisa mexer no console de novo. (Essa seção também serve para remover quem saiu da equipe.)
4. Cada pessoa instala o app, entra com a própria conta e escolhe o próprio nome na lista de membros.
5. Quem não estiver na lista vê "esta conta ainda não está na lista do ministério" e o app continua só com os dados do aparelho — sem acesso aos da equipe.

## O que passa a sincronizar

| O que | Comportamento |
|---|---|
| Escalas e cultos | iguais em todos os aparelhos, atualizando na hora |
| Repertório (músicas) | idem; música adicionada por um aparece para todos |
| Presença no culto | cada pessoa confirma o próprio nome; o contador soma todo mundo |
| Mensagens por culto | chat em tempo real entre a equipe |
| Avisos e aniversariantes | vêm da nuvem |

## Offline continua funcionando

O Firestore guarda uma cópia local. Sem internet, você abre o app, lê tudo, confirma presença e escreve mensagens — o que ficou pendente sobe quando o sinal volta. O login Google só é pedido uma vez por aparelho: depois a sessão fica salva.

## Limites e cuidados

- **Primeira abertura precisa de internet** para baixar o Firebase e fazer o login; depois o app abre offline normalmente.
- **O acesso é por e-mail.** Quem entra com uma conta Google liberada vê os dados. Para tirar alguém da equipe, remova o e-mail em **Sincronização → Quem pode entrar** (ou mude o `admin` para `false` no console).
- **Administrador x membro:** administradores liberam/removem pessoas; todo mundo da lista edita escalas, repertório e mensagens.
- **Apagar o app do celular** apaga a cópia local, mas os dados continuam na nuvem e voltam ao entrar de novo.
- O plano gratuito (Spark) cobre com folga uma equipe de louvor: 50 mil leituras e 20 mil escritas por dia.

## Se algo der errado

O painel **Sincronização** mostra o erro em vermelho, embaixo do status. Os mais comuns:

| Mensagem | O que fazer |
|---|---|
| `auth/unauthorized-domain` | faltou o passo 6 (adicionar o endereço do app) |
| `auth/operation-not-allowed` | faltou ativar o provedor Google no passo 5 |
| `permission-denied` | as regras do passo 7 não foram publicadas, ou a pessoa não está na lista |
| `Aguardando liberação` | o e-mail da pessoa não foi liberado ainda (passo 9.3) |
| `Este app já tem um administrador` | outra conta já fez o primeiro acesso; peça a ela para liberar o seu e-mail |
| `Não consegui concluir o cadastro` | falta internet no momento do cadastro, ou as regras do passo 7 não foram publicadas |
