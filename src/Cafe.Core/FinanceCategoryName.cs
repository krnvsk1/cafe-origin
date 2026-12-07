using System;
using System.Linq;

namespace Cafe.Core;

public class FinanceCategoryName
{
    private string _name;

    public FinanceCategoryName(string name)
    {
        _name = name?.Trim();
        if (string.IsNullOrEmpty(_name) || _name.Length > 100)
        {
            throw new ArgumentException("Invalid category name", nameof(name));
        }
    }

    public string Normalize()
    {
        return _name;
    }
}
