import 'dart:convert';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

// Passed at build time: flutter run --dart-define-from-file=../.env
const groqKey = String.fromEnvironment('GROQ_API_KEY');
const myWhatsApp = '970597532729'; // wa.me wants the number without + or leading zeros
const native = MethodChannel('transparevoice');
const videoExts = {'mp4', 'mov', '3gp', 'mkv', 'avi', 'webm'};

String numbered(List<String> texts) =>
    [for (var i = 0; i < texts.length; i++) 'الفويس ${i + 1}\n${texts[i].isEmpty ? '(ما في كلام)' : texts[i]}'].join('\n\n');

// VoiceMix colors, same tokens as the website (VoiceMix_Assets/Reference/Design-System.docx)
const vmGradient = LinearGradient(colors: [Color(0xFF7C3AED), Color(0xFFC026D3)], begin: Alignment.topLeft, end: Alignment.bottomRight);

ThemeData vmTheme(Brightness b) {
  final dark = b == Brightness.dark;
  final scheme = ColorScheme(
    brightness: b,
    primary: dark ? const Color(0xFFA855F7) : const Color(0xFF7138C5),
    onPrimary: Colors.white,
    secondary: dark ? const Color(0xFF7C3AED) : const Color(0xFF6325B3),
    onSecondary: Colors.white,
    error: dark ? const Color(0xFFFB7185) : const Color(0xFFB4233B),
    onError: Colors.white,
    surface: dark ? const Color(0xFF1D182C) : Colors.white,
    onSurface: dark ? const Color(0xFFF8F5FF) : const Color(0xFF20182F),
    surfaceContainerHighest: dark ? const Color(0xFF2B2140) : const Color(0xFFEEE8FA),
    onSurfaceVariant: dark ? const Color(0xFFB9AECF) : const Color(0xFF625773),
    outline: dark ? const Color(0xFF46365F) : const Color(0xFFDDD4EA),
  );
  return ThemeData(
    colorScheme: scheme,
    scaffoldBackgroundColor: dark ? const Color(0xFF100D1C) : const Color(0xFFF7F5FC),
    fontFamily: 'IBM Plex Sans Arabic', // falls back to the system font when it isn't installed
    appBarTheme: AppBarTheme(backgroundColor: Colors.transparent, foregroundColor: scheme.onSurface, elevation: 0, scrolledUnderElevation: 0),
    cardTheme: CardThemeData(color: scheme.surface, elevation: 0, shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: BorderSide(color: scheme.outline))),
    snackBarTheme: const SnackBarThemeData(behavior: SnackBarBehavior.floating),
  );
}

// light / dark / system, saved on the phone
final themeMode = ValueNotifier(ThemeMode.system);

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final saved = (await SharedPreferences.getInstance()).getString('theme');
  themeMode.value = ThemeMode.values.firstWhere((m) => m.name == saved, orElse: () => ThemeMode.system);
  runApp(const App());
}

class App extends StatelessWidget {
  const App({super.key});

  @override
  Widget build(BuildContext context) => ValueListenableBuilder(
        valueListenable: themeMode,
        builder: (context, mode, _) => MaterialApp(
          title: 'VoiceMix',
          debugShowCheckedModeBanner: false,
          theme: vmTheme(Brightness.light),
          darkTheme: vmTheme(Brightness.dark),
          themeMode: mode,
          builder: (context, child) => Directionality(textDirection: TextDirection.rtl, child: child!),
          home: const Home(),
        ),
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

  // history stays on this phone only, newest first; each entry is a JSON {name, text, at}
  Future<void> _remember(List<(String, String)> voices) async {
    final prefs = await SharedPreferences.getInstance();
    final at = DateTime.now().toIso8601String();
    await prefs.setStringList('voices', [
      for (final (name, t) in voices.reversed) jsonEncode({'name': name, 'text': t, 'at': at}),
      ...?prefs.getStringList('voices'),
    ]);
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
    final c = Theme.of(context).colorScheme;
    return Scaffold(
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 32, 20, 32),
          children: [
            Row(children: [
              ClipRRect(borderRadius: BorderRadius.circular(12), child: Image.asset('assets/icon.png', width: 40, height: 40)),
              const SizedBox(width: 10),
              Expanded(child: Text('VoiceMix', style: t.titleLarge!.copyWith(fontWeight: FontWeight.bold))),
              IconButton(tooltip: 'سجل النصوص', icon: const Icon(Icons.history_rounded), onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const History()))),
              IconButton(tooltip: 'المظهر', icon: const Icon(Icons.contrast_rounded), onPressed: _pickTheme),
            ]),
            const SizedBox(height: 20),
            // hero card in the VoiceMix gradient
            Container(
              padding: const EdgeInsets.all(20),
              decoration: BoxDecoration(gradient: vmGradient, borderRadius: BorderRadius.circular(24), boxShadow: [BoxShadow(color: const Color(0xFF7C3AED).withValues(alpha: .35), blurRadius: 24, offset: const Offset(0, 8))]),
              child: Row(children: [
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('تحويل الصوت إلى نص', style: t.titleLarge!.copyWith(fontWeight: FontWeight.bold, color: Colors.white)),
                    const SizedBox(height: 4),
                    Text('اختر ملف أو شارك فويس من الواتس للتطبيق مباشرة', style: t.bodyMedium!.copyWith(color: Colors.white.withValues(alpha: .9))),
                  ]),
                ),
                const SizedBox(width: 12),
                Container(
                  width: 64, height: 64,
                  decoration: BoxDecoration(color: Colors.white.withValues(alpha: .16), borderRadius: BorderRadius.circular(18)),
                  child: const Icon(Icons.mic_rounded, color: Colors.white, size: 36),
                ),
              ]),
            ),
            const SizedBox(height: 20),
            _card(
              dashed: true,
              child: Column(children: [
                Icon(Icons.graphic_eq_rounded, size: 48, color: c.primary),
                const SizedBox(height: 12),
                Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                  Text('لغة الكلام:  ', style: TextStyle(color: c.onSurfaceVariant)),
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
                if (busy) ...[const SizedBox(height: 20), LinearProgressIndicator(color: c.primary, backgroundColor: c.surfaceContainerHighest, borderRadius: BorderRadius.circular(4))],
                if (status.isNotEmpty) ...[const SizedBox(height: 12), Text(status, textAlign: TextAlign.center, style: TextStyle(color: c.onSurfaceVariant))],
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
                        Text(meta ?? '', style: t.bodySmall!.copyWith(color: c.onSurfaceVariant)),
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
                    decoration: BoxDecoration(color: c.surfaceContainerHighest, borderRadius: BorderRadius.circular(14), border: Border.all(color: c.outline)),
                    child: SelectableText(text!.isEmpty ? '(ما في كلام بالصوت)' : text!, style: TextStyle(fontSize: 17, height: 1.9, color: c.onSurface)),
                  ),
                ]),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Future<void> _pickTheme() async {
    final mode = await showModalBottomSheet<ThemeMode>(
      context: context,
      showDragHandle: true,
      builder: (context) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          for (final (m, label, icon) in [
            (ThemeMode.system, 'حسب النظام', Icons.brightness_auto_rounded),
            (ThemeMode.light, 'فاتح', Icons.light_mode_rounded),
            (ThemeMode.dark, 'داكن', Icons.dark_mode_rounded),
          ])
            ListTile(
              leading: Icon(icon),
              title: Text(label),
              trailing: themeMode.value == m ? Icon(Icons.check_rounded, color: Theme.of(context).colorScheme.primary) : null,
              onTap: () => Navigator.pop(context, m),
            ),
        ]),
      ),
    );
    if (mode == null) return;
    themeMode.value = mode;
    (await SharedPreferences.getInstance()).setString('theme', mode.name);
  }

  Widget _card({required Widget child, bool dashed = false}) {
    final c = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: dashed ? c.surfaceContainerHighest.withValues(alpha: .5) : c.surface,
        borderRadius: BorderRadius.circular(24),
        border: Border.all(color: c.outline, width: dashed ? 1.5 : 1),
      ),
      child: child,
    );
  }

  // dark: true is the main action, drawn in the VoiceMix gradient
  Widget _button(String label, IconData icon, {bool dark = false, required VoidCallback onTap}) {
    final c = Theme.of(context).colorScheme;
    final enabled = !busy;
    return Opacity(
      opacity: enabled ? 1 : .45,
      child: Material(
        color: Colors.transparent,
        child: Ink(
          height: 54,
          decoration: BoxDecoration(
            gradient: dark ? vmGradient : null,
            color: dark ? null : c.surfaceContainerHighest,
            borderRadius: BorderRadius.circular(14),
          ),
          child: InkWell(
            borderRadius: BorderRadius.circular(14),
            onTap: enabled ? onTap : null,
            child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
              Icon(icon, color: dark ? Colors.white : c.onSurface),
              const SizedBox(width: 8),
              Text(label, style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: dark ? Colors.white : c.onSurface)),
            ]),
          ),
        ),
      ),
    );
  }
}

class History extends StatefulWidget {
  const History({super.key});
  @override
  State<History> createState() => _HistoryState();
}

class _HistoryState extends State<History> {
  List<String> raw = [];

  @override
  void initState() {
    super.initState();
    SharedPreferences.getInstance().then((p) => setState(() => raw = p.getStringList('voices') ?? []));
  }

  Future<void> _delete(int i) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        content: const Text('أكيد بدك تحذف هالنص؟'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('لا')),
          TextButton(onPressed: () => Navigator.pop(c, true), child: const Text('احذف')),
        ],
      ),
    );
    if (ok != true) return;
    setState(() => raw.removeAt(i));
    (await SharedPreferences.getInstance()).setStringList('voices', raw);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('سجل النصوص')),
        body: raw.isEmpty
            ? Center(child: Text('لسا ما في نصوص محفوظة', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)))
            : ListView.separated(
                padding: const EdgeInsets.all(16),
                itemCount: raw.length,
                separatorBuilder: (_, _) => const SizedBox(height: 12),
                itemBuilder: (context, i) {
                  final v = jsonDecode(raw[i]) as Map<String, dynamic>;
                  final text = v['text'] as String;
                  return Card(
                    child: ListTile(
                      title: Text(v['name'] as String, style: const TextStyle(fontWeight: FontWeight.w600)),
                      subtitle: Text('${(v['at'] as String).substring(0, 16).replaceFirst('T', ' ')}\n${text.isEmpty ? '(ما في كلام)' : text}'),
                      isThreeLine: true,
                      // tap to copy
                      onTap: () {
                        Clipboard.setData(ClipboardData(text: text));
                        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('تم النسخ ✓')));
                      },
                      trailing: IconButton(tooltip: 'حذف', icon: const Icon(Icons.delete_outline_rounded), onPressed: () => _delete(i)),
                    ),
                  );
                },
              ),
      );
}
