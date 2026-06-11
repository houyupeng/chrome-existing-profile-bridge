using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace ChromeExistingProfileNativeHost
{
    internal sealed class PendingRequest
    {
        public ManualResetEventSlim WaitHandle = new ManualResetEventSlim(false);
        public bool Completed;
        public bool Ok;
        public object Result;
        public string Error;
    }

    internal static class Program
    {
        private const string PipeName = "chrome-existing-profile-native-host";
        private static readonly object OutputLock = new object();
        private static readonly object StateLock = new object();
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer
        {
            MaxJsonLength = int.MaxValue,
            RecursionLimit = 100
        };

        private static readonly Dictionary<string, PendingRequest> Pending = new Dictionary<string, PendingRequest>(StringComparer.Ordinal);
        private static readonly Stream Input = Console.OpenStandardInput();
        private static readonly Stream Output = Console.OpenStandardOutput();
        private static volatile bool IsRunning = true;
        private static int NextRequestId = 1;
        private static Dictionary<string, object> Client;

        private static int Main()
        {
            var pipeThread = new Thread(PipeAcceptLoop) { IsBackground = true };
            pipeThread.Start();

            try
            {
                NativeMessageLoop();
                return 0;
            }
            catch
            {
                return 1;
            }
            finally
            {
                IsRunning = false;
                lock (StateLock)
                {
                    foreach (var item in Pending.Values)
                    {
                        item.Error = "native_host_stopped";
                        item.Completed = true;
                        item.WaitHandle.Set();
                    }
                    Pending.Clear();
                }
            }
        }

        private static void NativeMessageLoop()
        {
            while (true)
            {
                var message = ReadNativeMessage();
                if (message == null)
                {
                    return;
                }

                HandleNativeMessage(message);
            }
        }

        private static Dictionary<string, object> ReadNativeMessage()
        {
            var lengthBuffer = new byte[4];
            var read = ReadExact(Input, lengthBuffer, 0, lengthBuffer.Length);
            if (read == 0)
            {
                return null;
            }
            if (read != 4)
            {
                throw new EndOfStreamException("Failed to read native message length.");
            }

            var length = BitConverter.ToInt32(lengthBuffer, 0);
            if (length < 0 || length > 64 * 1024 * 1024)
            {
                throw new InvalidDataException("Invalid native message length.");
            }

            var body = new byte[length];
            if (ReadExact(Input, body, 0, length) != length)
            {
                throw new EndOfStreamException("Failed to read full native message body.");
            }

            return Json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(body));
        }

        private static int ReadExact(Stream stream, byte[] buffer, int offset, int count)
        {
            var total = 0;
            while (total < count)
            {
                var read = stream.Read(buffer, offset + total, count - total);
                if (read <= 0)
                {
                    break;
                }
                total += read;
            }

            return total;
        }

        private static void HandleNativeMessage(Dictionary<string, object> message)
        {
            var type = GetString(message, "type");
            if (string.Equals(type, "hello", StringComparison.Ordinal))
            {
                lock (StateLock)
                {
                    Client = new Dictionary<string, object>(StringComparer.Ordinal)
                    {
                        { "id", GetString(message, "clientId") ?? "primary" },
                        { "extensionVersion", GetString(message, "extensionVersion") },
                        { "browser", GetString(message, "browser") ?? "chrome" },
                        { "connectedAt", DateTime.UtcNow.ToString("o") },
                        { "lastSeenAt", DateTime.UtcNow.ToString("o") }
                    };
                }
                return;
            }

            if (string.Equals(type, "response", StringComparison.Ordinal))
            {
                var requestId = GetString(message, "requestId");
                if (string.IsNullOrWhiteSpace(requestId))
                {
                    return;
                }

                PendingRequest pending = null;
                lock (StateLock)
                {
                    if (Client != null)
                    {
                        Client["lastSeenAt"] = DateTime.UtcNow.ToString("o");
                    }
                    if (Pending.TryGetValue(requestId, out pending))
                    {
                        Pending.Remove(requestId);
                    }
                }

                if (pending == null)
                {
                    return;
                }

                pending.Ok = GetBoolean(message, "ok");
                pending.Result = message.ContainsKey("result") ? message["result"] : null;
                pending.Error = GetString(message, "error");
                pending.Completed = true;
                pending.WaitHandle.Set();
            }
        }

        private static void PipeAcceptLoop()
        {
            while (IsRunning)
            {
                NamedPipeServerStream pipe = null;
                try
                {
                    pipe = new NamedPipeServerStream(PipeName, PipeDirection.InOut, 8, PipeTransmissionMode.Byte, PipeOptions.Asynchronous);
                    pipe.WaitForConnection();
                    var connectedPipe = pipe;
                    pipe = null;
                    ThreadPool.QueueUserWorkItem(_ => HandlePipeClient(connectedPipe));
                }
                catch
                {
                    if (pipe != null)
                    {
                        pipe.Dispose();
                    }
                    Thread.Sleep(250);
                }
            }
        }

        private static void HandlePipeClient(NamedPipeServerStream pipe)
        {
            using (pipe)
            using (var reader = new StreamReader(pipe, new UTF8Encoding(false)))
            using (var writer = new StreamWriter(pipe, new UTF8Encoding(false)) { AutoFlush = true })
            {
                Dictionary<string, object> request = null;
                try
                {
                    var line = reader.ReadLine();
                    if (string.IsNullOrWhiteSpace(line))
                    {
                        return;
                    }

                    request = Json.Deserialize<Dictionary<string, object>>(line);
                    var response = HandlePipeRequest(request);
                    writer.WriteLine(Json.Serialize(response));
                }
                catch (Exception error)
                {
                    var response = new Dictionary<string, object>(StringComparer.Ordinal)
                    {
                        { "ok", false },
                        { "error", error.Message }
                    };
                    writer.WriteLine(Json.Serialize(response));
                }
            }
        }

        private static Dictionary<string, object> HandlePipeRequest(Dictionary<string, object> request)
        {
            var type = GetString(request, "type");
            if (string.Equals(type, "status", StringComparison.Ordinal))
            {
                return GetStatusResponse();
            }

            if (!string.Equals(type, "call", StringComparison.Ordinal))
            {
                throw new InvalidOperationException("Unsupported native host request.");
            }

            if (!IsClientConnected())
            {
                return new Dictionary<string, object>(StringComparer.Ordinal)
                {
                    { "ok", false },
                    { "error", "native_host_not_connected" }
                };
            }

            var commandType = GetString(request, "commandType");
            if (string.IsNullOrWhiteSpace(commandType))
            {
                throw new InvalidOperationException("Missing commandType.");
            }

            var timeoutMs = GetInt(request, "timeoutMs", 15000);
            var requestId = NextPipeRequestId();
            var pending = new PendingRequest();

            lock (StateLock)
            {
                Pending[requestId] = pending;
                if (Client != null)
                {
                    Client["lastSeenAt"] = DateTime.UtcNow.ToString("o");
                }
            }

            SendNativeMessage(new Dictionary<string, object>(StringComparer.Ordinal)
            {
                { "type", "command" },
                { "requestId", requestId },
                { "commandType", commandType },
                { "payload", request.ContainsKey("payload") ? request["payload"] : new Dictionary<string, object>() }
            });

            if (!pending.WaitHandle.Wait(Math.Max(1000, timeoutMs)))
            {
                lock (StateLock)
                {
                    Pending.Remove(requestId);
                }
                return new Dictionary<string, object>(StringComparer.Ordinal)
                {
                    { "ok", false },
                    { "error", "Native host command timed out." }
                };
            }

            if (!pending.Ok)
            {
                return new Dictionary<string, object>(StringComparer.Ordinal)
                {
                    { "ok", false },
                    { "error", string.IsNullOrWhiteSpace(pending.Error) ? "native_host_command_failed" : pending.Error }
                };
            }

            return new Dictionary<string, object>(StringComparer.Ordinal)
            {
                { "ok", true },
                { "result", pending.Result }
            };
        }

        private static Dictionary<string, object> GetStatusResponse()
        {
            Dictionary<string, object> clientCopy = null;
            lock (StateLock)
            {
                if (Client != null)
                {
                    clientCopy = new Dictionary<string, object>(Client, StringComparer.Ordinal);
                }
            }

            return new Dictionary<string, object>(StringComparer.Ordinal)
            {
                { "ok", true },
                { "transport", "native_host" },
                { "hostName", "com.codex.chrome_existing_profile" },
                { "pipeName", PipeName },
                { "connected", clientCopy != null },
                { "client", clientCopy }
            };
        }

        private static bool IsClientConnected()
        {
            lock (StateLock)
            {
                return Client != null;
            }
        }

        private static string NextPipeRequestId()
        {
            var value = Interlocked.Increment(ref NextRequestId);
            return "native-" + value.ToString();
        }

        private static void SendNativeMessage(Dictionary<string, object> payload)
        {
            var json = Json.Serialize(payload);
            var bytes = Encoding.UTF8.GetBytes(json);
            var length = BitConverter.GetBytes(bytes.Length);
            lock (OutputLock)
            {
                Output.Write(length, 0, length.Length);
                Output.Write(bytes, 0, bytes.Length);
                Output.Flush();
            }
        }

        private static string GetString(IDictionary<string, object> message, string key)
        {
            object value;
            if (message == null || !message.TryGetValue(key, out value) || value == null)
            {
                return null;
            }
            return Convert.ToString(value);
        }

        private static bool GetBoolean(IDictionary<string, object> message, string key)
        {
            object value;
            if (message == null || !message.TryGetValue(key, out value) || value == null)
            {
                return false;
            }
            return Convert.ToBoolean(value);
        }

        private static int GetInt(IDictionary<string, object> message, string key, int fallback)
        {
            object value;
            if (message == null || !message.TryGetValue(key, out value) || value == null)
            {
                return fallback;
            }

            int parsed;
            return int.TryParse(Convert.ToString(value), out parsed) ? parsed : fallback;
        }
    }
}
