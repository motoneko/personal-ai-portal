# Cloud speech adapter

Speech is supplied by MiniMax using speech-2.8-hd and the system voice
Chinese (Mandarin)_Male_Announcer. The metered service requires a separate
ordinary platform API key. No voice model weights are distributed.

Runtime dependencies: Python (PSF license), Debian FFmpeg (see package copyright
files for enabled codecs and licenses). FFmpeg validates and transcodes provider
MP3 audio to the portal's stored MP3 format.
