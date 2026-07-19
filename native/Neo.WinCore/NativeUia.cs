using System.Windows.Automation;

namespace Neo.WinCore;

internal static class NativeUia
{
    public sealed record Query(string? AutomationId, string? Name, string? ControlType);

    public static object Scan(int maxElements)
    {
        var foreground = NativeWindows.ForegroundHandle();
        if (foreground == 0) throw new InvalidOperationException("No foreground window");
        var root = AutomationElement.FromHandle(foreground);
        var limit = Math.Clamp(maxElements, 1, 500);
        var elements = new List<object>();
        var visited = 0;

        void Add(AutomationElement element)
        {
            visited++;
            try
            {
                var current = element.Current;
                var rectangle = current.BoundingRectangle;
                if (!current.IsOffscreen && rectangle.Width >= 3 && rectangle.Height >= 3) elements.Add(Signature(element));
            }
            catch (ElementNotAvailableException) { }
        }

        var candidateLimit = Math.Max(limit * 8, 500);
        foreach (var element in Walk(root, candidateLimit))
        {
            Add(element);
            if (elements.Count >= limit) break;
        }
        return new { hwnd = $"0x{foreground:X}", count = elements.Count, truncated = elements.Count >= limit || visited >= candidateLimit, visited, elements };
    }

    public static object Find(Query query)
    {
        var match = Resolve(query);
        return match is null ? new { found = false, score = 0, element = (object?)null } : new { found = true, score = match.Value.Score, element = (object?)Signature(match.Value.Element) };
    }

    public static object Invoke(Query query, bool dryRun)
    {
        var match = RequireMatch(query);
        string method;
        if (match.Element.TryGetCurrentPattern(InvokePattern.Pattern, out var invoke)) { method = "Invoke"; if (!dryRun) ((InvokePattern)invoke).Invoke(); }
        else if (match.Element.TryGetCurrentPattern(TogglePattern.Pattern, out var toggle)) { method = "Toggle"; if (!dryRun) ((TogglePattern)toggle).Toggle(); }
        else if (match.Element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var select)) { method = "SelectionItem"; if (!dryRun) ((SelectionItemPattern)select).Select(); }
        else if (match.Element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out var expand))
        {
            method = "ExpandCollapse";
            if (!dryRun) { var pattern = (ExpandCollapsePattern)expand; if (pattern.Current.ExpandCollapseState == ExpandCollapseState.Expanded) pattern.Collapse(); else pattern.Expand(); }
        }
        else throw new InvalidOperationException("Element has no supported semantic action pattern");
        return new { invoked = !dryRun, dryRun, method, score = match.Score, element = Signature(match.Element) };
    }

    public static object SetValue(Query query, string value, bool dryRun)
    {
        var match = RequireMatch(query);
        if (!match.Element.TryGetCurrentPattern(ValuePattern.Pattern, out var raw)) throw new InvalidOperationException("Element does not support ValuePattern");
        var pattern = (ValuePattern)raw;
        if (pattern.Current.IsReadOnly) throw new InvalidOperationException("Element value is read-only");
        if (!dryRun) pattern.SetValue(value);
        return new { set = !dryRun, dryRun, score = match.Score, expectedValue = value, element = Signature(match.Element) };
    }

    public static object Toggle(Query query, bool dryRun)
    {
        var match = RequireMatch(query);
        if (!match.Element.TryGetCurrentPattern(TogglePattern.Pattern, out var raw)) throw new InvalidOperationException("Element does not support TogglePattern");
        var pattern = (TogglePattern)raw;
        var before = pattern.Current.ToggleState.ToString();
        if (!dryRun) pattern.Toggle();
        var after = dryRun ? before : ((TogglePattern)match.Element.GetCurrentPattern(TogglePattern.Pattern)).Current.ToggleState.ToString();
        return new { toggled = !dryRun, dryRun, score = match.Score, before, after, element = Signature(match.Element) };
    }

    private static (AutomationElement Element, int Score) RequireMatch(Query query) => Resolve(query) ?? throw new InvalidOperationException("No matching UI Automation element");

    private static (AutomationElement Element, int Score)? Resolve(Query query)
    {
        if (string.IsNullOrWhiteSpace(query.AutomationId) && string.IsNullOrWhiteSpace(query.Name) && string.IsNullOrWhiteSpace(query.ControlType))
            throw new ArgumentException("At least one target identity field is required");
        var foreground = NativeWindows.ForegroundHandle();
        var root = AutomationElement.FromHandle(foreground);
        (AutomationElement Element, int Score)? best = null;
        foreach (var element in Walk(root, 5000))
        {
            try
            {
                var score = Score(element, query);
                if (score > 0 && (best is null || score > best.Value.Score)) best = (element, score);
                if (score >= 210) break;
            }
            catch (ElementNotAvailableException) { }
        }
        return best;
    }

    private static IEnumerable<AutomationElement> Walk(AutomationElement root, int maxVisited)
    {
        var walker = TreeWalker.ControlViewWalker;
        var stack = new Stack<AutomationElement>();
        stack.Push(root);
        var visited = 0;
        while (stack.Count > 0 && visited++ < maxVisited)
        {
            var element = stack.Pop();
            yield return element;
            try
            {
                var children = new List<AutomationElement>();
                var child = walker.GetFirstChild(element);
                while (child is not null && children.Count < 1000)
                {
                    children.Add(child);
                    child = walker.GetNextSibling(child);
                }
                for (var index = children.Count - 1; index >= 0; index--) stack.Push(children[index]);
            }
            catch (ElementNotAvailableException) { }
        }
    }
    private static int Score(AutomationElement element, Query query)
    {
        var score = 0;
        var id = element.Current.AutomationId ?? "";
        var name = element.Current.Name ?? "";
        var control = element.Current.ControlType?.ProgrammaticName.Replace("ControlType.", "", StringComparison.OrdinalIgnoreCase) ?? "";
        if (!string.IsNullOrWhiteSpace(query.AutomationId)) score += id.Equals(query.AutomationId, StringComparison.OrdinalIgnoreCase) ? 100 : 0;
        if (!string.IsNullOrWhiteSpace(query.Name)) score += name.Equals(query.Name, StringComparison.OrdinalIgnoreCase) ? 80 : name.Contains(query.Name, StringComparison.OrdinalIgnoreCase) ? 35 : 0;
        if (!string.IsNullOrWhiteSpace(query.ControlType)) score += control.Equals(query.ControlType, StringComparison.OrdinalIgnoreCase) ? 30 : 0;
        return score;
    }

    private static object Signature(AutomationElement element)
    {
        var current = element.Current;
        var rectangle = current.BoundingRectangle;
        var patterns = element.GetSupportedPatterns().Select(pattern => pattern.ProgrammaticName.Replace("PatternIdentifiers.Pattern", "", StringComparison.OrdinalIgnoreCase)).ToArray();
        string runtimeId;
        try { runtimeId = string.Join(".", element.GetRuntimeId()); } catch { runtimeId = ""; }
        return new {
            runtimeId,
            processId = current.ProcessId,
            hwnd = $"0x{current.NativeWindowHandle:X}",
            automationId = current.AutomationId ?? "",
            controlType = current.ControlType?.ProgrammaticName.Replace("ControlType.", "", StringComparison.OrdinalIgnoreCase) ?? "",
            name = current.Name ?? "",
            className = current.ClassName ?? "",
            frameworkId = current.FrameworkId ?? "",
            bounds = new { x = rectangle.X, y = rectangle.Y, width = rectangle.Width, height = rectangle.Height },
            enabled = current.IsEnabled,
            offscreen = current.IsOffscreen,
            patterns
        };
    }
}
