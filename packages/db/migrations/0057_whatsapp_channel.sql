-- WhatsApp joins email and SMS as a channel. (A new enum value is usable only after this commits,
-- so the rest is in the next migration.)
alter type ntf.channel add value if not exists 'whatsapp';
