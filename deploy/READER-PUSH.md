# Instant punches: the reader sends each punch itself (optional)

Today the office relay asks the reader for new punches every 10 seconds and sends them to the cloud. A punch is
on the Dashboard within about 15–20 seconds. A reader can also send each punch **itself**, the moment it
happens, straight to the cloud. The system is ready for that (address `/hik/<device key>`). Keep the relay
running as a backup either way: if a pushed punch is lost, the relay still finds it on the reader within
10 seconds, and a punch that arrives twice is stored once.

> **Not tested on Trade Ethiopia's reader.** When the reader (Hikvision DS-K1T341AMF, firmware V3.1.7) was
> set up on 7 Dec 2026, its web page showed **no "HTTP Listening" setting**, only ISUP (a different Hikvision
> protocol the system does not speak). The steps below work only if the reader offers HTTP Listening, for
> example after a firmware update. Check before relying on it.

## What the reader must support

1. **HTTP Listening** (also called "HTTP Host", "Alarm Server" or "Event upload over HTTP").
2. **HTTPS** to the server. The cloud address only accepts `https://`. A reader that can send only
   plain `http://` gets a "moved" answer, which readers do not follow, so the punch would be lost.
   (The relay would still pick it up.)

If either is missing, keep using the relay alone. It is fast enough for the 30-second goal.

## Steps (someone with the reader's admin login, on the office network)

1. In the system, open **Settings → Fingerprint readers** and copy the **HTTP Listening URL** shown on the
   reader's card (it starts with `/hik/`). Treat it like a password: anyone who has it can send punches for
   this reader.
2. Open the reader's web page (for example `http://192.168.100.44`) and log in as admin.
3. Find **Configuration → Network → Advanced Settings → HTTP Listening** (the name and place differ by
   firmware).
4. Fill in:
   - **Event alarm IP / domain name:** `attendance-tracking-dusky.vercel.app`
   - **URL:** the HTTP Listening URL from step 1 (`/hik/…`)
   - **Port:** `443`
   - **Protocol:** `HTTPS`
5. Save. If there is a **Test** button, press it.
6. Punch once at the reader. Within a few seconds:
   - **Settings → Fingerprint readers → Show last message** shows the message the reader sent;
   - the punch is on the Dashboard.
   If nothing arrives within a minute, turn HTTP Listening off again and keep the relay alone.

## When it works

- Punches appear within about 15 seconds (the time the open page takes to ask "anything new?").
- Leave the relay running. It does not know which punches the reader already sent, so it sends each punch
  a second time; the cloud stores it once. That is one extra small call per punch, about 100–150 a day.
