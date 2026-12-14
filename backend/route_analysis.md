# E-Mail Proxy and Client: Datenfluss und Routing-Architektur

Dieses Dokument visualisiert den Datenfluss zwischen dem Angular-Frontend (Client) und dem Express-Backend (Proxy) als Mermaid-Diagramme. Um Komplexität zu vermeiden, ist die Architektur nach den primären fachlichen Domänen aufgeteilt:

1. E-Mail-Lesen & Verwaltung (Client API)
2. E-Mail-Download & Synchronisation (Download API)
3. Serverkonfiguration (Config API)
4. E-Mail-Versand (Email Sender API)

---

## 1. E-Mail-Lesen & Verwaltung (Client API)

Dieser Bereich ist zuständig für das Abrufen bereits heruntergeladener E-Mails aus der lokalen SQLite-Datenbank des Proxys.

```mermaid
sequenceDiagram
    autonumber
    participant UI as Angular UI
    participant ES as EmailService (Frontend)
    participant RP as Route: /api/client (Backend)
    participant C as EmailDownloaderController
    participant DB as SQLite DB (Proxy)

    UI->>ES: getMailboxes(server)
    ES->>RP: GET /:server/mailboxes
    RP->>C: getAvailableMailboxes()
    C->>DB: Query mailboxes
    DB-->>C: list of mailboxes
    C-->>RP: JSON Response
    RP-->>ES: MailboxResponse
    ES-->>UI: update mailboxes$

    UI->>ES: getEmailsByMailbox(server, mailbox)
    ES->>RP: GET /:server/emails/mailbox/:mailbox
    RP->>C: getEmailsByMailbox()
    C->>DB: Query emails by mailbox
    DB-->>C: list of emails
    C-->>RP: JSON Response
    RP-->>ES: ServerEmailResponse (mapped to Email[])
    ES-->>UI: render emails

    UI->>ES: getAttachments(server, emailId)
    ES->>RP: GET /:server/emails/:emailId/attachments
    RP->>C: getAttachments()
    C->>DB: Query attachments by emailId
    DB-->>C: list of metadata
    C-->>RP: JSON Response
    RP-->>ES: { attachments }

    UI->>ES: deleteEmail(server, emailId)
    ES->>RP: DELETE /:server/emails/:emailId
    RP->>C: deleteEmail()
    C->>DB: delete from DB & filesystem (optional IMAP delete)
    C-->>RP: success
    RP-->>ES: JSON Response
```

## 2. E-Mail-Download & IMAP-Synchronisation (Download API)

Dieser Bereich kümmert sich um die Echtzeit-Kommunikation mit dem originären IMAP-Server über den Proxy.

```mermaid
sequenceDiagram
    autonumber
    participant UI as Angular UI
    participant ES as EmailService (Frontend)
    participant RP as Route: /api/download (Backend)
    participant C as EmailDownloaderController
    participant IMAP as Originärer IMAP-Server
    participant Queue as EmailAnalysisQueue

    UI->>ES: downloadMailboxEmails(server, mailbox)
    ES->>RP: GET /:mailbox?server=...
    RP->>C: downloadFromMailbox()
    C->>IMAP: Connect & Fetch Unseen Emails
    IMAP-->>C: Stream of Emails
    C->>C: Parse, save HTML/Attachments to Disk, save to DB
    C->>Queue: recoverUnfinishedJobs() (Async AI Analysis)
    C-->>RP: success (count)
    RP-->>ES: JSON Response

    UI->>ES: fetchOriginalServerMailboxes(server)
    Note right of UI: Wird fürs "Server Config Reload" genutzt
    ES->>RP: GET /list-mailboxes?server=...
    RP->>C: getMailboxesOnServer()
    C->>IMAP: list()
    IMAP-->>C: mailboxes structure
    C-->>RP: JSON Response
    RP-->>ES: ReloadConfigResponse

    UI->>ES: downloadAllEmails(server)
    ES->>RP: GET /download-all?server=...
    RP->>C: downloadAllEmails()
    C->>IMAP: Iterate all configured mailboxes & Fetch
    IMAP-->>C: Streams of Emails
    C-->>RP: success (count)
```

## 3. Serverkonfiguration (Config API)

Verwaltung der IMAP/SMTP-Server-Anmeldedaten (Master DB).

```mermaid
sequenceDiagram
    autonumber
    participant UI as Angular UI
    participant IS as ImapServerService (Frontend)
    participant RP as Route: /api/config (Backend)
    participant C as EmailDownloaderController
    participant DB as Master SQLite DB (master.db)

    UI->>IS: loadServers() / onInit
    IS->>RP: GET /settings
    RP->>C: getConfiguredServers()
    C->>DB: SELECT * FROM servers
    DB-->>C: list of configs
    C-->>RP: JSON Response
    RP-->>IS: servers[]
    IS-->>UI: update servers$ subject

    UI->>IS: updateServer(id, updates, mailboxes)
    IS->>RP: POST /settings
    RP->>C: saveServerConfig()
    C->>DB: Update credentials & saved mailboxes
    C-->>RP: success
    RP-->>IS: Response
    IS->>IS: loadServers() (Trigger Reload)

    UI->>IS: deleteServer(name)
    IS->>RP: DELETE /settings/:name
    RP->>C: deleteServerConfig()
    C->>DB: DELETE FROM servers
    C-->>RP: success
```

## 4. E-Mail-Versand (Email Sender API)

Dieser Flow sendet E-Mails via SMTP (Nodemailer) über den Proxy.

```mermaid
sequenceDiagram
    autonumber
    participant UI as Angular UI
    participant ES as EmailService (Frontend)
    participant RP as Route: /api/email (Backend)
    participant C as EmailSenderController
    participant SMTP as Originärer SMTP-Server

    UI->>ES: sendEmail(email, attachments[])
    Note right of UI: Packt FormData samt Dateien
    ES->>RP: POST /send (Multipart)
    RP->>RP: Multer speichert temp. Attachments in uploads/
    RP->>C: sendEmail()
    C->>SMTP: SMTP Connect (via Nodemailer)
    C->>SMTP: Send Mail (Text, HTML, Attachments)
    SMTP-->>C: OK (Message ID)
    C-->>RP: result {success}
    RP->>RP: Cleanup uploads/
    RP-->>ES: JSON Response
    ES-->>UI: success
```
