import 'dart:convert';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;

// Passed at build time: flutter run --dart-define-from-file=../.env
const groqKey = String.fromEnvironment('GROQ_API_KEY');
// Supabase project: every transcription is saved there so history.html on the laptop can see it
const supabaseUrl = String.fromEnvironment('SUPABASE_URL');
const supabaseKey = String.fromEnvironment('SUPABASE_ANON_KEY');
const myWhatsApp = '970597532729'; // wa.me wants the number without + or leading zeros
const native = MethodChannel('transparevoice');
const videoExts = {'mp4', 'mov', '3gp', 'mkv', 'avi', 'webm'};

String numbered(List<String> texts) =>
    [for (var i = 0; i < texts.length; i++) 'الفويس ${i + 1}\n${texts[i].isEmpty ? '(ما في كلام)' : texts[i]}'].join('\n\n');

void main() => runApp(const App());

class App extends StatelessWidget {
  const App({super.key});

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'TranspareVoice',
        debugShowCheckedModeBanner: false,
        theme: ThemeData(
          colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xFF18181B), surface: Colors.white),
          scaffoldBackgroundColor: const Color(0xFFFAFAFA),
        ),
        builder: (context, child) => Directionality(textDirection: TextDirection.rtl, child: child!),
        home: const Home(),
      );
}

class Home extends StatefulWidget {
  const Home({super.key});
  @override
  State<Home> createState() => _HomeState();
}

class _HomeState extends State<Home> {
  String lang = 'ar';
  String status = '';
  bool busy = false;
  String? text, meta, audioPath; // audioPath is set when the source was a video, so it can be saved

  @override
  void initState() {
    super.initState();
    native.setMethodCallHandler((call) async {
      if (call.method == 'shareReceived') _takeShared();
    });
    _takeShared(); // app opened from WhatsApp's share menu
  }

  Future<void> _takeShared() async {
    final paths = await native.invokeListMethod<String>('takeSharedFiles') ?? [];
    if (paths.isEmpty || !mounted) return;
    if (paths.length > 1) return _transcribe(paths);
    final path = paths.first;
    if (!_isVideo(path)) return _transcribe(paths);
    // a shared video: let the user pick what to do with it
    final toAudio = await showModalBottomSheet<bool>(
      context: context,
      showDragHandle: true,
      builder: (context) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text('شو بدك تعمل بالفيديو؟', style: Theme.of(context).textTheme.titleMedium!.copyWith(fontWeight: FontWeight.w600)),
            const SizedBox(height: 16),
            _button('حوّلو لنص', Icons.text_snippet_outlined, dark: true, onTap: () => Navigator.pop(context, false)),
            const SizedBox(height: 12),
            _button('حوّلو لصوت واحفظو', Icons.music_note_outlined, onTap: () => Navigator.pop(context, true)),
          ]),
        ),
      ),
    );
    if (toAudio == true) _videoToAudio(path);
    if (toAudio == false) _transcribe(paths);
  }

  bool _isVideo(String path) => videoExts.contains(path.split('.').last.toLowerCase());

  Future<void> _run(String msg, Future<void> Function() job) async {
    if (busy) return;
    setState(() => (busy = true, status = msg));
    try {
      await job();
      setState(() => status = '');
    } catch (e) {
      setState(() => status = 'صار خطأ: ${e is PlatformException ? e.message : e}');
    } finally {
      setState(() => busy = false);
    }
  }

  Future<String?> _pick(FileType type) async {
    final files = await FilePicker.pickFiles(type: type);
    return files.isEmpty ? null : files.first.path;
  }

  // several files (shared together) come out numbered, in the order they were shared
  Future<void> _transcribe(List<String> paths) => _run('عم يحوّل الصوت لنص...', () async {
        if (groqKey.isEmpty) throw 'مفتاح Groq ناقص: شغّل التطبيق مع --dart-define-from-file=../.env';
        final t0 = DateTime.now();
        audioPath = null;
        if (paths.length == 1) {
          final (t, name) = await _whisper(paths.first);
          _done(t, name, t0);
          return _remember([(name, t)]);
        }
        final texts = <String>[], saved = <(String, String)>[];
        for (var i = 0; i < paths.length; i++) {
          setState(() => status = 'عم يحوّل الفويس ${i + 1} من ${paths.length}...');
          try {
            final (t, name) = await _whisper(paths[i]);
            texts.add(t);
            saved.add(('الفويس ${i + 1} · $name', t));
          } catch (e) {
            // one bad file shouldn't throw away the others' text
            texts.add('(صار خطأ: ${e is PlatformException ? e.message : e})');
          }
        }
        audioPath = null; // saving the audio only makes sense for a single video
        _done(numbered(texts), '${paths.length} فويسات', t0);
        await _remember(saved);
      });

  // saves to the site's history; a failure only warns, the text is already on screen
  Future<void> _remember(List<(String, String)> voices) async {
    if (supabaseUrl.isEmpty) return;
    setState(() => status = 'عم يحفظ بالسجل...');
    try {
      // one at a time so the ids (and the history page's order) follow the voices' order
      for (final (name, t) in voices) {
        final r = await http.post(Uri.parse('$supabaseUrl/rest/v1/voices'),
            headers: {'content-type': 'application/json', 'apikey': supabaseKey},
            body: jsonEncode({'name': name, 'text': t}));
        if (r.statusCode != 201) throw 'HTTP ${r.statusCode}';
      }
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('ما انحفظ بالسجل: $e')));
    }
  }

  void _done(String t, String what, DateTime t0) {
    final secs = DateTime.now().difference(t0).inMilliseconds / 1000;
    setState(() => (text = t, meta = '$what · خلص خلال ${secs.toStringAsFixed(1)} ثانية'));
  }

  // returns (text, file name)
  Future<(String, String)> _whisper(String path) async {
    // send only the audio track of videos: much smaller upload, and under Groq's 25MB limit
    if (_isVideo(path)) audioPath = path = (await native.invokeMethod<String>('extractAudio', {'path': path}))!;
    var name = path.split('/').last;
    // WhatsApp voice notes are .opus files, which are Ogg inside; Groq only knows the .ogg name
    if (name.endsWith('.opus')) name = '${name.substring(0, name.length - 5)}.ogg';
    final req = http.MultipartRequest('POST', Uri.parse('https://api.groq.com/openai/v1/audio/transcriptions'))
      ..headers['Authorization'] = 'Bearer $groqKey'
      ..fields['model'] = 'whisper-large-v3-turbo'
      ..files.add(await http.MultipartFile.fromPath('file', path, filename: name));
    if (lang.isNotEmpty) req.fields['language'] = lang;
    final res = await http.Response.fromStream(await req.send());
    final j = jsonDecode(utf8.decode(res.bodyBytes));
    if (res.statusCode != 200) throw j['error']?['message'] ?? 'HTTP ${res.statusCode}';
    return ((j['text'] as String).trim(), name);
  }

  Future<void> _videoToAudio(String path) => _run('عم يطلّع الصوت من الفيديو...', () async {
        final audio = (await native.invokeMethod<String>('extractAudio', {'path': path}))!;
        await _save(audio);
      });

  Future<void> _save(String audio) async {
    final where = await native.invokeMethod<String>('saveToMusic', {'path': audio});
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('انحفظ الصوت بـ $where ✓')));
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Scaffold(
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 32, 20, 32),
          children: [
            Center(child: ClipRRect(borderRadius: BorderRadius.circular(16), child: Image.asset('assets/icon.png', width: 72, height: 72))),
            const SizedBox(height: 16),
            Text('تحويل الصوت إلى نص', textAlign: TextAlign.center, style: t.headlineMedium!.copyWith(fontWeight: FontWeight.bold, color: const Color(0xFF18181B))),
            const SizedBox(height: 8),
            Text('اختر ملف أو شارك فويس من الواتس للتطبيق مباشرة', textAlign: TextAlign.center, style: t.bodyMedium!.copyWith(color: Colors.black54)),
            const SizedBox(height: 28),
            _card(
              dashed: true,
              child: Column(children: [
                const Icon(Icons.graphic_eq_rounded, size: 56, color: Color(0xFF38BDF8)),
                const SizedBox(height: 16),
                Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                  const Text('لغة الكلام:  ', style: TextStyle(color: Colors.black54)),
                  DropdownButton<String>(
                    value: lang,
                    underline: const SizedBox(),
                    items: const [
                      DropdownMenuItem(value: 'ar', child: Text('العربية')),
                      DropdownMenuItem(value: 'en', child: Text('English')),
                      DropdownMenuItem(value: '', child: Text('تلقائي')),
                    ],
                    onChanged: busy ? null : (v) => setState(() => lang = v!),
                  ),
                ]),
                const SizedBox(height: 12),
                _button('حوّل صوت لنص', Icons.text_snippet_outlined, dark: true, onTap: () async {
                  final p = await _pick(FileType.any);
                  if (p != null) _transcribe([p]);
                }),
                const SizedBox(height: 12),
                _button('حوّل فيديو لصوت واحفظو', Icons.music_note_outlined, onTap: () async {
                  final p = await _pick(FileType.video);
                  if (p != null) _videoToAudio(p);
                }),
                if (busy) ...[const SizedBox(height: 20), const LinearProgressIndicator(color: Color(0xFF18181B), backgroundColor: Color(0xFFE4E4E7))],
                if (status.isNotEmpty) ...[const SizedBox(height: 12), Text(status, textAlign: TextAlign.center, style: const TextStyle(color: Colors.black54))],
              ]),
            ),
            if (text != null) ...[
              const SizedBox(height: 20),
              _card(
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Row(children: [
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text('النص', style: t.titleMedium!.copyWith(fontWeight: FontWeight.w600)),
                        Text(meta ?? '', style: t.bodySmall!.copyWith(color: Colors.black38)),
                      ]),
                    ),
                    IconButton(
                      tooltip: 'نسخ',
                      icon: const Icon(Icons.copy_rounded),
                      onPressed: () {
                        Clipboard.setData(ClipboardData(text: text!));
                        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('تم النسخ ✓')));
                      },
                    ),
                    IconButton(
                      tooltip: 'ابعت عالواتس',
                      icon: const Icon(Icons.send_rounded),
                      // opens the chat with the text filled in; WhatsApp only sends after the user taps send
                      onPressed: () => native.invokeMethod('openUrl', {'url': 'https://wa.me/$myWhatsApp?text=${Uri.encodeComponent(text!)}'}),
                    ),
                    if (audioPath != null) IconButton(tooltip: 'حفظ الصوت', icon: const Icon(Icons.save_alt_rounded), onPressed: () => _save(audioPath!)),
                  ]),
                  const SizedBox(height: 12),
                  Container(
                    padding: const EdgeInsets.all(16),
                    decoration: BoxDecoration(color: const Color(0xFFFAFAFA), borderRadius: BorderRadius.circular(14), border: Border.all(color: const Color(0xFFE4E4E7))),
                    child: SelectableText(text!.isEmpty ? '(ما في كلام بالصوت)' : text!, style: const TextStyle(fontSize: 17, height: 1.9, color: Color(0xFF27272A))),
                  ),
                ]),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _card({required Widget child, bool dashed = false}) => Container(
        padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(
          color: dashed ? const Color(0xFFF4F4F5) : Colors.white,
          borderRadius: BorderRadius.circular(24),
          border: Border.all(color: const Color(0xFFD4D4D8), width: dashed ? 1.5 : 1),
        ),
        child: child,
      );

  Widget _button(String label, IconData icon, {bool dark = false, required VoidCallback onTap}) => SizedBox(
        width: double.infinity,
        height: 54,
        child: FilledButton.icon(
          onPressed: busy ? null : onTap,
          icon: Icon(icon),
          label: Text(label, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
          style: FilledButton.styleFrom(
            backgroundColor: dark ? const Color(0xFF18181B) : const Color(0xFFE4E4E7),
            foregroundColor: dark ? Colors.white : const Color(0xFF18181B),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
          ),
        ),
      );
}
