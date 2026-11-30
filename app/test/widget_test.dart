import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:transparevoice/main.dart';

void main() {
  testWidgets('home shows both actions; a shared file starts transcription', (tester) async {
    final calls = <String>[];
    List<String>? shared;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(native, (c) async {
      calls.add(c.method);
      return c.method == 'takeSharedFiles' ? shared : null;
    });

    await tester.pumpWidget(const App());
    expect(find.text('حوّل صوت لنص'), findsOneWidget);
    expect(find.text('حوّل فيديو لصوت واحفظو'), findsOneWidget);
    expect(calls, ['takeSharedFiles']); // checks for a WhatsApp share on startup

    // a share arriving while the app is open: no key in tests, so it must fail with the key message
    shared = ['/cache/shared/0/PTT-1.opus'];
    await tester.binding.defaultBinaryMessenger.handlePlatformMessage(
        'transparevoice', const StandardMethodCodec().encodeMethodCall(const MethodCall('shareReceived')), (_) {});
    await tester.pumpAndSettle();
    expect(calls, ['takeSharedFiles', 'takeSharedFiles']);
    expect(find.textContaining('مفتاح Groq ناقص'), findsOneWidget);
  });

  testWidgets('a shared video asks audio or text; audio extracts and saves', (tester) async {
    final calls = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(native, (c) async {
      calls.add(c.method);
      return switch (c.method) {
        'takeSharedFiles' => ['/cache/shared/0/VID-1.mp4'],
        'extractAudio' => '/cache/VID-1.m4a',
        'saveToMusic' => 'Music/TranspareVoice/VID-1.m4a',
        _ => null,
      };
    });

    await tester.pumpWidget(const App());
    await tester.pumpAndSettle();
    expect(find.text('شو بدك تعمل بالفيديو؟'), findsOneWidget);
    await tester.tap(find.text('حوّلو لصوت واحفظو'));
    await tester.pumpAndSettle();
    expect(calls, ['takeSharedFiles', 'extractAudio', 'saveToMusic']);
    expect(find.textContaining('انحفظ الصوت'), findsOneWidget);
  });

  test('several voices come out numbered in order', () {
    expect(numbered(['أهلا', '', 'باي']), 'الفويس 1\nأهلا\n\nالفويس 2\n(ما في كلام)\n\nالفويس 3\nباي');
  });
}
