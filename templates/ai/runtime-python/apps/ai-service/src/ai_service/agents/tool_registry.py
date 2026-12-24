"""Workspace-scoped tool registry for agent executions."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from ..security.errors import AiServiceError


@dataclass(frozen=True)
class RegisteredTool:
    name: str
    description: str
    required_permission: str | None
    handler: Callable[[str, dict[str, Any]], dict[str, Any]]


class ToolRegistry:
    def __init__(self) -> None:
        self._tools: dict[str, RegisteredTool] = {}

    def register(self, tool: RegisteredTool) -> None:
        if tool.name in self._tools:
            raise ValueError(f'Tool "{tool.name}" is already registered.')
        self._tools[tool.name] = tool

    def list_names(self) -> list[str]:
        return sorted(self._tools.keys())

    def invoke(
        self,
        name: str,
        workspace_id: str,
        permissions: frozenset[str],
        args: dict[str, Any],
    ) -> dict[str, Any]:
        tool = self._tools.get(name)
        if tool is None:
            raise AiServiceError(404, "NOT_FOUND", f'Tool "{name}" not found.')
        if tool.required_permission and tool.required_permission not in permissions:
            raise AiServiceError(
                403, "FORBIDDEN", f"Missing required permission: {tool.required_permission}"
            )
        return tool.handler(workspace_id, args)
