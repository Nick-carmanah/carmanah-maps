# Sharing with no signal

How to get map data from one phone to another when neither has cell service
or Wi-Fi, including iPhone to Android. Two different problems:

- **Layers** (pins, lines, areas, tracks, with notes and attributes) are
  small: a few kilobytes once compressed. They can go from one phone's screen
  to the other phone's camera. That is **Send by QR**, built into the app.
- **Whole maps** (GeoPDFs) are megabytes. QR codes are far too slow for
  those. What works today, and what to build next, is in the second half.

<!-- PART-1 -->

## Whole maps: what works today, with no new code

A map leaves the app through the share sheet (My Maps → a map → Share: the
original PDF, byte for byte) and comes in through Import. So anything that
moves a file between two phones works.

| Between | Use | Needs | Notes |
|---|---|---|---|
| iPhone → iPhone | AirDrop | Wi-Fi and Bluetooth switched on, phones within about 10 m. No network, no service. | Receiver: Contacts Only, or "Everyone for 10 Minutes". From iOS 26.2 a non-contact also enters a one-time code; whether that step works with no service is **to verify on devices**. [1][2] |
| Android → Android | Quick Share | Wi-Fi and Bluetooth on, screens unlocked, phones close. Google says it works with no internet. | The "share by QR code / link" path in Quick Share goes through Google's servers and does **not** work offline. Use the nearby-device path. [3][4] |
| iPhone ↔ newer Android | Quick Share ↔ AirDrop | A supported Android phone (below). iPhone set to "Everyone for 10 Minutes". On Samsung, "Share with Apple devices" turned on in Quick Share settings. | Google describes it as direct, phone to phone, no server. Nobody has published a test with both phones out of service: **to verify on devices**, first thing. [4][5][6] |
| Any phone ↔ any phone | USB-C memory stick | A stick formatted exFAT or FAT32. iPhone 15 or later plugs in directly; older (Lightning) iPhones need Apple's Lightning-to-USB camera adapter. | Share → Save to Files → the stick; on the other phone, Import → pick it from the stick. Slow sticks that draw a lot of power may need a powered hub on iPhone. [7][8] |

**Which Android phones talk to AirDrop.** It started on the Pixel 10 in
November 2025. Google's help page now lists Pixel 8a and later for sending
to Apple devices and Pixel 9 and later (not the 9a) for receiving, plus
"certain" Samsung, Oppo, OnePlus, Vivo, Xiaomi, Honor, Transsion and
Motorola phones. A December 2026 roundup counts more than 70 models,
including Galaxy S24 and later and the Z Fold/Flip 6 and later. Older and
cheaper Androids are not on it, so this cannot be the only answer for a
mixed crew. [4][6]

**What does not work.** A USB-C cable straight from phone to phone: in the
one hands-on report found, the Android phone could see only the iPhone's
photos and videos, and nothing went the other way, so a PDF can't move like
that. **To verify on devices** if anyone wants to rely on it. [9]

## Whole maps: what could be built

Everything fast enough for megabytes needs a Wi-Fi link between the two
phones. With no router in the bush, that means one phone's hotspot, used
only as a local network: no internet behind it.

### The link: whose hotspot?

This is the part most likely to go wrong, and it is the same for options A
and B below.

- **iPhone as the hotspot.** Apple documents Personal Hotspot only as a way
  to share the phone's cellular connection. With no SIM, or cellular data
  off, the switch is greyed out. With a SIM but no coverage, reports
  disagree: some say the Wi-Fi network stays up and phones can join, older
  ones say it won't start. Apple says nothing either way. **To verify on
  devices**, out of coverage, not in airplane mode. [10]
- **Android as the hotspot.** The ordinary hotspot with no service or no
  SIM depends on the phone maker and carrier: some start it, some refuse.
  **To verify on devices.** But Android also has a "local-only hotspot"
  that an app can start (Android 8 and later): a Wi-Fi network made for
  exactly this, with no internet by design, whose name and password the
  system hands to the app. That needs native code, so it is crew-app work.
  [11][12]
- **The useful coincidence.** iPhone to iPhone already has AirDrop and
  Android to Android has Quick Share. The only pair that needs something
  new is iPhone ↔ Android, and that pair always has an Android phone in it.
  So the plan can be "the Android phone hosts, the iPhone joins" every time,
  and the iPhone hotspot question stops mattering.
- **Joining.** By hand: Settings → Wi-Fi on the iPhone (Android shows its
  hotspot as a QR code the iPhone camera can read). From the crew app: iOS
  can join a named network with one system prompt (`NEHotspotConfiguration`,
  needs the Hotspot Configuration capability); Android can do the same
  (`WifiNetworkSpecifier`, Android 10 and later). [13][14]
- **A fallback that needs no testing of phones' quirks:** a pocket travel
  router on a battery. Both phones join its Wi-Fi; it has no internet and
  doesn't care about SIMs.

### A. Hotspot + a direct browser connection (WebRTC), set up by QR codes

Both phones are on the hotspot's Wi-Fi with the app open. The sender shows a
QR code (its connection offer), the receiver scans it and shows one back
(its answer), the sender scans that, and the two apps are connected
directly. The map then goes over that connection in pieces, with the same
checksum check as everywhere else in the app.

- **Where the code lives:** all in this repo. It is ordinary web code
  (`RTCPeerConnection` and a data channel), so it runs in the test site and
  in the embedded crew-app build alike. The QR encoder and scanner from Send
  by QR are reused for the two codes. No crew-app work for a first version
  where people turn the hotspot on by hand.
- **Speed:** no solid phone-to-phone figures were found. Desktop tests reach
  hundreds of megabits; one 2018 phone-to-laptop report gives about
  1.5 MB/s. Even the low figure sends a 50 MB map in about half a minute.
  **To verify on devices.** [15][16]
- **The connection details fit in a QR code.** A data-channel-only offer is
  roughly 1,000–1,800 bytes raw and about 650 compressed, inside what one
  code holds (2,953 bytes). If it ever doesn't fit, Send by QR's animated
  codes carry it. [17]
- **Known problems, each to verify on devices:**
  - *Local addresses hidden on iPhone.* To protect privacy, browsers hide
    the phone's local address in the connection details behind a random
    `.local` name, which the other phone may not be able to look up on a
    phone hotspot. WebKit shows the real address once the page has been
    given camera access, and scanning the QR code needs the camera anyway,
    so this should sort itself out. Android's Chrome and web view appear to
    give real addresses always (inferred from Chromium's build settings,
    not from a current statement). [18][19]
  - *iPhone "Local Network" permission.* Apple's note says traffic from a
    web view or Safari doesn't need it; one Apple forum answer reads the
    other way. [20]
  - *Old phones.* WebRTC in an iOS app's web view needs iOS 14.3 or later;
    Android's web view has had it since Android 5. [21]
  - *The hotspot itself* (above), and whether a phone hotspot lets its
    guests talk to the host (it must, for the internet sharing it exists
    for, but nobody documents it).
  - *The screen must stay on* at both ends for the length of the transfer.

### B. Hotspot + the crew app serving the file to the other phone's browser

The sending phone's crew app starts a tiny web server and shows a QR code
with an address like `http://192.168.43.1:8080/…`. The other phone, on the
same hotspot, scans it with its ordinary camera, the browser downloads the
PDF, and the person opens it in Carmanah Maps or Avenza.

- **Where the code lives:** the server is native code, so it is crew-app
  work: a Capacitor plugin on each platform that streams the file from disk.
  Several small community plugins exist (built on GCDWebServer for iOS and
  NanoHTTPD for Android); none is obviously well maintained, and the ones
  that pass every request through JavaScript would choke on a 200 MB map.
  Map-side work is small: a "Send over Wi-Fi" button and the QR code. [22]
- **Good:** the receiver needs nothing installed. It works for a contractor
  or another agency's phone, or a laptop.
- **Known problems, each to verify on devices:**
  - iOS suspends the app, and with it the server, as soon as it leaves the
    screen. The sender must keep the app open and awake. [23]
  - Serving needs no "Local Network" permission on iPhone according to
    Apple's note, but anything that connects outward or advertises does.
    [20]
  - The receiving side cannot be the web app fetching the file itself: a
    page loaded over https is not allowed to fetch from a plain `http://`
    address on the local network in Safari, and Chrome's rules are in flux.
    Hence "open the address in the browser" rather than "import directly".
    Inside the crew app a native download could do it. [24][25]
  - The hotspot itself (above).

### C. Bluetooth in the crew app

Ruled out for maps. Ordinary Bluetooth file transfer isn't open to iPhone
apps (it is reserved for certified accessories), and Bluetooth Low Energy,
which is open, moves somewhere between 5 and 65 kB per second between
phones in published tests. A 50 MB map would take from a quarter of an hour
to hours, with a custom native plugin on both platforms to write first
(the community Capacitor Bluetooth plugin can't act as the sending side).
Web pages on iPhone have no Bluetooth access at all. Its one real use would
be passing a hotspot's name and password, and a QR code already does that.
[26][27][28]

### Also looked at

- **Wi-Fi Aware.** Apple added it in iOS 26 (iPhone 12 and later) and
  Android has had it since Android 8 on phones with the hardware. On paper
  it is the right tool: a direct Wi-Fi link with no hotspot. In practice the
  only reports found of iPhone-to-Android use are failures (the iPhone not
  finding the Android phone, pairing not completing), and Apple promises
  only the "possibility" of working with other makers. Worth another look
  in a year; not something to build on now. [29][30][31]
- **Wi-Fi Direct** has no iPhone API, and Apple's own peer-to-peer Wi-Fi
  (Multipeer Connectivity) works only between Apple devices. [13]
- **Faster QR codes.** Published animated-QR projects report 5–60 kB/s
  between phones with native scanners or very dense codes. At the top of
  that range a 5 MB map is a minute and a half of holding two phones still,
  and a 50 MB map a quarter of an hour. Not worth chasing for maps. [32][33]

## Recommendation

1. **Before writing anything, three tests with the crew's real phones, out
   of service** (a morning's work, no code):
   - Quick Share ↔ AirDrop between an iPhone and the newest Android on the
     crew. If it works offline, newer phones are already covered.
   - A USB-C stick through the Files apps, both directions. This is the
     fallback that works for every phone today.
   - Hotspots: does each Android model the crew carries start its hotspot
     with no service, can an iPhone join it, and does an iPhone with no
     coverage start its own?
2. **Build next: option A (the direct browser connection), as a short
   prototype first.** It is entirely in this repo, it reuses the QR encoder
   and scanner that now exist, and it can be tried on the test site on two
   real phones without waiting for a crew-app release. A day or two gets a
   test page that connects two phones on a hotspot and pushes a 50 MB file
   across, which answers the open questions above for good. If it holds up,
   it becomes "Send over Wi-Fi" next to Send by QR.
3. **If the direct connection won't come up on real phones, build option B
   instead.** It is cruder but has fewer moving parts in the browser, at
   the cost of native work and a store release.
4. **Crew-app work, in either case, to make it one tap instead of a trip
   through Settings** (not needed for the prototype):
   - Android: start a local-only hotspot and hand its name and password to
     the map page (which shows them as a QR code).
   - iPhone: join that network from the app (one system prompt).
   - Both: keep the screen awake during a transfer (the web version of this
     is unreliable inside app web views), and for option B the file server.
   - Register the app to open PDF and KMZ files, so "Open in Carmanah" shows
     up when a file arrives by AirDrop, Quick Share or the browser.
5. **Leave Bluetooth and Wi-Fi Aware alone** for now.

How much is crew-app work: for option A, none to prove it and about a week's
worth of small native pieces to polish it (item 4). For option B, the server
is the feature, so most of it.

## To verify on devices

Nothing in this list could be tested from a desk.

- [ ] Send by QR between two real phones, both directions, iPhone ↔ Android
      (see the list in the first half).
- [ ] Quick Share ↔ AirDrop with both phones out of service.
- [ ] AirDrop's one-time code for non-contacts (iOS 26.2) with no service.
- [ ] USB-C stick: save from the app to the stick and import from it, on an
      iPhone and an Android phone.
- [ ] iPhone Personal Hotspot with a SIM and no coverage: does it start,
      can an Android phone join, can the two reach each other.
- [ ] Each Android model's hotspot with no service, and with no SIM.
- [ ] WebRTC between Safari/the crew app on iPhone and Chrome/the crew app
      on Android over a phone hotspot: does it connect, what speed.
- [ ] Whether the iPhone asks for "Local Network" permission for any of it.
- [ ] Screen staying awake during a long transfer, in the browser and in the
      crew app, on both platforms.

## Sources

Read December 2026. Where a point rests on one report or on inference it
says so above.

1. Apple Support, "Use AirDrop on your iPhone or iPad": https://support.apple.com/102538
2. MacRumors, AirDrop codes in iOS 26.2: https://www.macrumors.com/2025/11/17/ios-26-2-airdrop-codes/
3. Android, "Quick Share on Android": https://www.android.com/articles/quick-share-on-android/
4. Google Help, "Share files with Quick Share": https://support.google.com/android/answer/9286773
5. Google Security Blog, Quick Share support for AirDrop (Nov 2025): https://security.googleblog.com/2025/11/android-quick-share-support-for-airdrop-security.html
6. Android Authority, Quick Share ↔ AirDrop supported devices: https://www.androidauthority.com/android-quick-share-airdrop-supported-devices-3743829/
7. Apple, iPhone User Guide, external storage devices: https://support.apple.com/guide/iphone/external-storage-devices-iph95baac91f/ios
8. Google Help, Files by Google and USB storage: https://support.google.com/files/answer/9301516
9. Hands-on, iPhone 15 to Pixel 8 by cable (Japanese): https://hypergadget.jp/iphone15_pixel8_datatransfer/
10. Apple, iPhone User Guide, "Share your internet connection": https://support.apple.com/guide/iphone/share-your-internet-connection-iph45447ca6/ios
11. Android Developers, local-only hotspot: https://developer.android.com/develop/connectivity/wifi/localonlyhotspot
12. Android Developers, `WifiManager`: https://developer.android.com/reference/android/net/wifi/WifiManager
13. Apple, TN3111 "iOS Wi-Fi API overview": https://developer.apple.com/documentation/technotes/tn3111-ios-wifi-api-overview
14. Android Developers, Wi-Fi network request API: https://developer.android.com/develop/connectivity/wifi/wifi-bootstrap
15. web.dev, "Send data between browsers with WebRTC data channels": https://web.dev/articles/webrtc-datachannels
16. discuss-webrtc, data channel throughput reports: https://groups.google.com/g/discuss-webrtc/c/NCZLRRMmb1s
17. "Serverless WebRTC" write-up: https://aweirdimagination.net/2020/06/14/serverless-webrtc/
18. WebKit blog, "A closer look into WebRTC": https://webkit.org/blog/7763/a-closer-look-into-webrtc/
19. Chromium, `net/features.gni` (mDNS build setting): https://chromium.googlesource.com/chromium/src.git/+/HEAD/net/features.gni
20. Apple, TN3179 "Understanding local network privacy": https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy
21. caniuse data, getUserMedia/Stream API: https://raw.githubusercontent.com/Fyrd/caniuse/main/features-json/stream.json
22. Example plugin, `@cantoo/capacitor-http-server`: https://www.jsdelivr.com/package/npm/@cantoo/capacitor-http-server
23. Apple Developer Forums, sockets and app suspension: https://developer.apple.com/forums/thread/85038
24. Chrome for Developers, Local Network Access: https://developer.chrome.com/blog/local-network-access
25. WebKit bug 279249 (http on the local machine from https pages): https://bugs.webkit.org/show_bug.cgi?id=279249
26. Apple, QA1657 (Bluetooth and the External Accessory framework): https://developer.apple.com/library/content/qa/qa1657/_index.html
27. Nordic DevZone, L2CAP and GATT throughput with iOS: https://devzone.nordicsemi.com/f/nordic-q-a/61028/confusion-to-use-l2cap-vs-gatt-for-max-throughput-with-ios
28. Capawesome, Bluetooth Low Energy plugin: https://capawesome.io/docs/sdks/capacitor/bluetooth-low-energy/
29. Apple, Wi-Fi Aware framework: https://developer.apple.com/documentation/WiFiAware
30. Apple Developer Forums, Wi-Fi Aware with Android: https://developer.apple.com/forums/thread/790195
31. Android Developers, Wi-Fi Aware: https://developer.android.com/develop/connectivity/wifi/wifi-aware
32. "Animated QR data transfer with Gomobile and Gopherjs" (TXQR, fountain codes): https://divan.dev/posts/fountaincodes/
33. Blockchain Commons, multipart UR (animated QR in hardware wallets): https://github.com/BlockchainCommons/Research/blob/master/papers/bcr-2024-001-multipart-ur.md
34. WebKit bug 254545 (Screen Wake Lock in home-screen web apps): https://bugs.webkit.org/show_bug.cgi?id=254545
35. Android Developers, `WebChromeClient.onPermissionRequest`: https://developer.android.com/reference/android/webkit/WebChromeClient
