// Lấy hình từ camera USB3 Vision của OMRON SENTECH (đo trên STC-MBS500U3V) — bridge.mjs tự biên dịch bằng csc có sẵn trong Windows.
// stdout: mỗi hình = 16 byte đầu ("SNTF", rộng, cao, số byte — uint32 LE) + ảnh xám 8 bit. stdin: "N" = xin một hình · "E <µs>" phơi · "G <0–208>" khuếch đại.
// Chỉ gửi hình MỚI NHẤT khi được xin: máy giải không kịp thì bỏ hình cũ, không dồn hàng. stdin đóng ⇒ thoát, nhả camera.
// Mã thoát: 0 bình thường · 3 không mở được camera · 4 mất camera giữa chừng.
using System;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Threading;
using Sentech.GenApiDotNET;
using Sentech.StApiDotNET;

static class SentechGrab
{
    static int credits; static string exposure, gain; static volatile bool quit;

    static int Main(string[] args)
    {
        string bin = args[0];
        AppDomain.CurrentDomain.AssemblyResolve += (s, e) => { string f = Path.Combine(bin, new AssemblyName(e.Name).Name + ".dll"); return File.Exists(f) ? Assembly.LoadFrom(f) : null; };
        return Run();
    }

    static void ReadCommands()
    {
        string line;
        while ((line = Console.In.ReadLine()) != null)
        {
            if (line == "N") Interlocked.Increment(ref credits);
            else if (line.StartsWith("E ")) Interlocked.Exchange(ref exposure, line.Substring(2));
            else if (line.StartsWith("G ")) Interlocked.Exchange(ref gain, line.Substring(2));
        }
        quit = true;
    }

    static void SetFloat(INodeMap map, string name, string text)
    {
        IFloat node = map.GetNode<IFloat>(name);
        double v = double.Parse(text, CultureInfo.InvariantCulture);
        node.SetValue(Math.Min(node.Maximum, Math.Max(node.Minimum, v)), false);
    }
    static void SetEnum(INodeMap map, string name, string value)
    {
        IEnum node = map.GetNode<IEnum>(name);
        if (node != null && node.IsWritable) node.FromString(value);
    }

    static int Run()
    {
        bool opened = false;
        try
        {
            using (var api = new CStApiAutoInit())
            using (var system = new CStSystem())
            using (var device = system.CreateFirstStDevice())
            {
                INodeMap map = device.GetRemoteIStPort().GetINodeMap();
                SetEnum(map, "TriggerMode", "Off"); SetEnum(map, "PixelFormat", "Mono8");
                SetEnum(map, "ExposureAuto", "Off"); SetEnum(map, "GainAuto", "Off"); SetEnum(map, "ExposureMode", "Timed");
                Console.Error.WriteLine("OPEN " + device.GetIStDeviceInfo().DisplayName);
                opened = true;
                new Thread(ReadCommands) { IsBackground = true }.Start();
                using (var output = Console.OpenStandardOutput())
                using (var stream = device.CreateStDataStream(0))
                {
                    stream.StartAcquisition(); device.AcquisitionStart();
                    byte[] head = new byte[16]; head[0] = (byte)'S'; head[1] = (byte)'N'; head[2] = (byte)'T'; head[3] = (byte)'F';
                    while (!quit)
                    {
                        string e = Interlocked.Exchange(ref exposure, null), g = Interlocked.Exchange(ref gain, null);
                        if (e != null) SetFloat(map, "ExposureTime", e);
                        if (g != null) SetFloat(map, "Gain", g);
                        using (var buffer = stream.RetrieveBuffer(3000))
                        {
                            var info = buffer.GetIStStreamBufferInfo();
                            if (!info.IsImagePresent || info.IsIncomplete || Volatile.Read(ref credits) <= 0) continue;
                            Interlocked.Decrement(ref credits);
                            IStImage image = buffer.GetIStImage();
                            byte[] data = image.GetByteArray();
                            BitConverter.GetBytes(image.ImageWidth).CopyTo(head, 4); BitConverter.GetBytes(image.ImageHeight).CopyTo(head, 8);
                            BitConverter.GetBytes(data.Length).CopyTo(head, 12);
                            output.Write(head, 0, 16); output.Write(data, 0, data.Length); output.Flush();
                        }
                    }
                    device.AcquisitionStop(); stream.StopAcquisition();
                }
            }
            return 0;
        }
        catch (Exception e) { Console.Error.WriteLine("ERR " + e.Message.Replace('\r', ' ').Replace('\n', ' ')); return opened ? 4 : 3; }
    }
}
