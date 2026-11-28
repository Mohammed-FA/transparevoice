import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:transparevoice/main.dart';

void main() {
  testWidgets('home shows both actions; a shared file starts transcription', (tester) async {
    final calls = <String>[];
    String? shared;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(native, (c) async {
      calls.add(c.method);
      return c.method == 'takeSharedFile' ? shared : null;
    });

    await tester.pumpWidget(const App());
    expect(find.text('حوّل صوت لنص'), findsOneWidget);
    expect(find.text('حوّل فيديو لصوت واحفظو'), findsOneWidget);
    expect(calls, ['takeSharedFile']); // checks for a WhatsApp share on startup

    // a share arriving while the app is open: no key in tests, so it must fail with the key message
    shared = '/cache/shared/PTT-1.opus';
    await tester.binding.defaultBinaryMessenger.handlePlatformMessage(
        'transparevoice', const StandardMethodCodec().encodeMethodCall(const MethodCall('shareReceived')), (_) {});
    await tester.pumpAndSettle();
    expect(calls, ['takeSharedFile', 'takeSharedFile']);
    expect(find.textContaining('مفتاح Groq ناقص'), findsOneWidget);
  });

  testWidgets('a shared video asks audio or text; audio extracts and saves', (tester) async {
    final calls = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(native, (c) async {
      calls.add(c.method);
      return switch (c.method) {
        'takeSharedFile' => '/cache/shared/VID-1.mp4',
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
    expect(calls, ['takeSharedFile', 'extractAudio', 'saveToMusic']);
    expect(find.textContaining('انحفظ الصوت'), findsOneWidget);
  });
}
