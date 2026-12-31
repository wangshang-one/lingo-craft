# Set up speech services

Lingo Craft uses Google Cloud Text-to-Speech (Chirp 3 HD) and Azure Speech for read-aloud. Pronunciation assessment uses Azure Speech. See the [speech design](../architecture/speech.md) and [decision 0088](../decisions/README.md#0088-speech-part-1-encrypted-local-credentials-googleazure-read-aloud-and-local-audio-cache).

## Google Cloud

1. Open the Google Cloud console and create a project with billing enabled.
2. In **APIs & Services**, enable **Cloud Text-to-Speech API**.
3. In **APIs & Services → Credentials**, create an API key and restrict it to the Cloud Text-to-Speech API.
4. In Lingo Craft, open **Settings → Voice services** and enter the Google API key.

## Microsoft Azure

1. In the Azure portal, create a **Speech** resource in a region that supports the intended features. Where available, choose the **Free F0** tier for initial testing.
2. Open **Keys and Endpoint** and copy **Key 1** and the resource region.
3. In Lingo Craft, open **Settings → Voice services** and enter the Azure key and region.

## Keys and billing

The app stores keys using the operating system's encrypted storage on this computer. Enter them again when setting up another computer. Keep keys out of chat, the repository, and screenshots. If a key is exposed, revoke it in the provider console and replace it.

Check the provider's current prices and allowances before testing. Set billing alerts in the provider console if needed. Google Cloud budget alerts report spending and do not cap read-aloud usage. See [Google Cloud pricing](https://cloud.google.com/text-to-speech/pricing) and [Azure Speech pricing](https://azure.microsoft.com/en-us/pricing/details/cognitive-services/speech-services/).
