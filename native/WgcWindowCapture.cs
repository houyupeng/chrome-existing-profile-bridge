using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Threading;
using Windows.Foundation;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;

namespace ChromeToolWgc
{
    internal static class Program
    {
        private const uint D3D11_CREATE_DEVICE_BGRA_SUPPORT = 0x20;
        private const int D3D_DRIVER_TYPE_HARDWARE = 1;
        private static readonly Guid GraphicsCaptureItemIid = new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");

        private static int Main(string[] args)
        {
            try
            {
                long hwndValue = 0;
                string outputPath = null;
                int timeoutMs = 5000;

                ParseArgs(args, ref hwndValue, ref outputPath, ref timeoutMs);
                if (hwndValue == 0)
                {
                    Console.WriteLine("[ERR] missing --hwnd");
                    return 2;
                }
                if (string.IsNullOrWhiteSpace(outputPath))
                {
                    Console.WriteLine("[ERR] missing --out");
                    return 3;
                }

                var parent = Path.GetDirectoryName(outputPath);
                if (!string.IsNullOrWhiteSpace(parent))
                {
                    Directory.CreateDirectory(parent);
                }

                var hwnd = new IntPtr(hwndValue);
                var item = CreateItemForWindow(hwnd);
                if (item == null)
                {
                    Console.WriteLine("[ERR] failed to create GraphicsCaptureItem for hwnd=" + hwnd);
                    return 4;
                }

                var device = CreateDirect3DDevice();
                if (device == null)
                {
                    Console.WriteLine("[ERR] failed to create IDirect3DDevice");
                    return 5;
                }

                CaptureOneFrame(item, device, outputPath, timeoutMs);
                Console.WriteLine("[OK] saved: " + outputPath);
                return 0;
            }
            catch (Exception ex)
            {
                Console.WriteLine("[ERR] " + ex.GetType().Name + ": " + ex.Message);
                Console.WriteLine(ex);
                return 1;
            }
        }

        private static void ParseArgs(string[] args, ref long hwndValue, ref string outputPath, ref int timeoutMs)
        {
            if (args == null)
            {
                return;
            }

            for (int i = 0; i < args.Length; i++)
            {
                var key = args[i] ?? string.Empty;
                if (!IsSwitch(key))
                {
                    continue;
                }

                var normalized = key.TrimStart('-').ToLowerInvariant();
                string value = null;
                if (i + 1 < args.Length)
                {
                    value = args[i + 1];
                }

                if (normalized == "hwnd" && value != null)
                {
                    long parsed;
                    if (long.TryParse(value, out parsed))
                    {
                        hwndValue = parsed;
                    }
                    i++;
                }
                else if (normalized == "out" && value != null)
                {
                    outputPath = value;
                    i++;
                }
                else if (normalized == "timeoutms" && value != null)
                {
                    int parsedTimeout;
                    if (int.TryParse(value, out parsedTimeout) && parsedTimeout > 0)
                    {
                        timeoutMs = parsedTimeout;
                    }
                    i++;
                }
            }
        }

        private static bool IsSwitch(string text)
        {
            if (string.IsNullOrWhiteSpace(text))
            {
                return false;
            }

            return text.StartsWith("-") || text.StartsWith("/");
        }

        private static void CaptureOneFrame(GraphicsCaptureItem item, IDirect3DDevice device, string outputPath, int timeoutMs)
        {
            using (var frameReady = new AutoResetEvent(false))
            {
                Direct3D11CaptureFrame capturedFrame = null;
                var framePool = Direct3D11CaptureFramePool.CreateFreeThreaded(device, DirectXPixelFormat.B8G8R8A8UIntNormalized, 1, item.Size);
                var session = framePool.CreateCaptureSession(item);

                TypedEventHandler<Direct3D11CaptureFramePool, object> handler = (pool, ignored) =>
                {
                    try
                    {
                        var frame = pool.TryGetNextFrame();
                        if (frame != null)
                        {
                            capturedFrame = frame;
                            frameReady.Set();
                        }
                    }
                    catch
                    {
                    }
                };

                framePool.FrameArrived += handler;
                session.StartCapture();

                if (!frameReady.WaitOne(timeoutMs))
                {
                    framePool.FrameArrived -= handler;
                    session.Dispose();
                    framePool.Dispose();
                    throw new TimeoutException("No frame arrived in timeout.");
                }

                framePool.FrameArrived -= handler;
                session.Dispose();
                framePool.Dispose();

                if (capturedFrame == null)
                {
                    throw new InvalidOperationException("Captured frame is null.");
                }

                using (capturedFrame)
                {
                    var bitmap = WaitAsync(SoftwareBitmap.CreateCopyFromSurfaceAsync(capturedFrame.Surface), 10000);
                    SaveSoftwareBitmapAsPng(bitmap, outputPath);
                    bitmap.Dispose();
                }
            }
        }

        private static void SaveSoftwareBitmapAsPng(SoftwareBitmap bitmap, string outputPath)
        {
            using (var stream = new InMemoryRandomAccessStream())
            {
                var encoder = WaitAsync(BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, stream), 10000);
                encoder.SetSoftwareBitmap(bitmap);
                WaitAction(encoder.FlushAsync(), 10000);

                var size = (uint)stream.Size;
                using (var reader = new DataReader(stream.GetInputStreamAt(0)))
                {
                    var loadOp = (IAsyncOperation<uint>)reader.LoadAsync(size);
                    WaitAsync(loadOp, 10000);
                    var bytes = new byte[size];
                    reader.ReadBytes(bytes);
                    File.WriteAllBytes(outputPath, bytes);
                }
            }
        }

        private static T WaitAsync<T>(IAsyncOperation<T> operation, int timeoutMs)
        {
            if (operation == null) throw new ArgumentNullException("operation");
            using (var done = new AutoResetEvent(false))
            {
                operation.Completed = (info, status) => done.Set();
                if (!done.WaitOne(timeoutMs))
                {
                    throw new TimeoutException("Async operation timeout.");
                }
            }

            return operation.GetResults();
        }

        private static void WaitAction(IAsyncAction action, int timeoutMs)
        {
            if (action == null) throw new ArgumentNullException("action");
            using (var done = new AutoResetEvent(false))
            {
                action.Completed = (info, status) => done.Set();
                if (!done.WaitOne(timeoutMs))
                {
                    throw new TimeoutException("Async action timeout.");
                }
            }

            action.GetResults();
        }

        private static GraphicsCaptureItem CreateItemForWindow(IntPtr hwnd)
        {
            var interop = (IGraphicsCaptureItemInterop)WindowsRuntimeMarshal.GetActivationFactory(typeof(GraphicsCaptureItem));
            IntPtr result;
            var iid = GraphicsCaptureItemIid;
            interop.CreateForWindow(hwnd, ref iid, out result);
            if (result == IntPtr.Zero)
            {
                return null;
            }

            var item = Marshal.GetObjectForIUnknown(result);
            Marshal.Release(result);
            return item as GraphicsCaptureItem;
        }

        private static IDirect3DDevice CreateDirect3DDevice()
        {
            IntPtr d3d11Device;
            IntPtr d3d11Context;
            int featureLevel;

            var hr = D3D11CreateDevice(
                IntPtr.Zero,
                D3D_DRIVER_TYPE_HARDWARE,
                IntPtr.Zero,
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                IntPtr.Zero,
                0,
                7,
                out d3d11Device,
                out featureLevel,
                out d3d11Context);

            if (hr < 0 || d3d11Device == IntPtr.Zero)
            {
                return null;
            }

            var dxgiGuid = new Guid("54EC77FA-1377-44E6-8C32-88FD5F44C84C");
            IntPtr dxgiDevice;
            Marshal.QueryInterface(d3d11Device, ref dxgiGuid, out dxgiDevice);

            IntPtr inspectable;
            hr = CreateDirect3D11DeviceFromDXGIDevice(dxgiDevice, out inspectable);

            Marshal.Release(dxgiDevice);
            Marshal.Release(d3d11Context);
            Marshal.Release(d3d11Device);

            if (hr < 0 || inspectable == IntPtr.Zero)
            {
                return null;
            }

            var device = (IDirect3DDevice)Marshal.GetObjectForIUnknown(inspectable);
            Marshal.Release(inspectable);
            return device;
        }

        [DllImport("d3d11.dll")]
        private static extern int D3D11CreateDevice(
            IntPtr pAdapter,
            int driverType,
            IntPtr software,
            uint flags,
            IntPtr pFeatureLevels,
            uint featureLevels,
            uint sdkVersion,
            out IntPtr ppDevice,
            out int pFeatureLevel,
            out IntPtr ppImmediateContext);

        [DllImport("d3d11.dll")]
        private static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgiDevice, out IntPtr graphicsDevice);

        [ComImport]
        [Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IGraphicsCaptureItemInterop
        {
            void CreateForWindow(IntPtr window, ref Guid iid, out IntPtr result);
            void CreateForMonitor(IntPtr monitor, ref Guid iid, out IntPtr result);
        }
    }
}
